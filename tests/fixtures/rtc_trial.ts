// Each admitted meeting owns one helper. The browser uses its native WebRTC.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { line_word, part_bytes_max, whole_bytes_max } from '../../src/shared/line_parts'
import type { Rtc } from '../../src/server/direct'

type Peer = ReturnType<Rtc['connect']>
type Lane = Parameters<Parameters<Peer['onDataChannel']['subscribe']>[0]>[0]

const queue_bytes_max = 8 * 1024 * 1024
const queue_writes_max = 4096
const exit_ms_max = 5000
export const rust_binary = fileURLToPath(
  new URL('./rtc_trial/target/release/yink-rtc-trial', import.meta.url),
)

class EventOf<T> {
  private callback: (value: T) => void = () => {}
  subscribe(callback: (value: T) => void) {
    this.callback = callback
  }
  tell(value: T) {
    this.callback(value)
  }
}

class RustLane implements Lane {
  readonly onMessage = new EventOf<Buffer | string>()
  readonly stateChanged = new EventOf<string>()
  readyState = 'open'
  constructor(readonly label: string, private id: number, private push: Push) {}
  send(data: Buffer) {
    if (this.readyState !== 'open' || data.length === 0) throw new Error('Invalid RTC send')
    this.push(this.id, data)
  }
  close() {
    if (this.readyState !== 'open') return
    this.readyState = 'closing'
    this.push(this.id + 4)
  }
  end() {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.stateChanged.tell('closed')
  }
}

type Push = (type: number, data?: Buffer) => void
type Answer = { type: 'answer'; sdp: string }
type Negotiation =
  | { phase: 'new' }
  | { phase: 'offered'; bytes: Buffer }
  | { phase: 'waiting'; resolve: (a: Answer) => void; reject: (e: Error) => void }
  | { phase: 'answered'; answer: Answer }
  | { phase: 'closed' }

type Mode = 'loopback' | 'network'

export function child_start(
  binary: string,
  mode: Mode,
  stun: readonly string[],
  whole_frames: boolean,
  launch = spawn,
) {
  const args = [mode === 'network' ? '--network' : '--loopback']
  if (stun.length) {
    if (mode !== 'network' || stun.length !== 1 || stun[0] !== 'stun:stun.cloudflare.com:3478') {
      throw new Error('Unsupported RTC server')
    }
    args.push('--stun')
  }
  if (whole_frames) args.push('--frames')
  return launch(binary, args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
}

function allowed(tag: number, size: number, whole: boolean, incoming: boolean) {
  if (tag === 0 || (!incoming && tag === 7)) return size > 0 && size <= part_bytes_max
  if (tag === 1 || tag === 2) {
    if (whole) return size === 1 || (size >= 5 && size <= whole_bytes_max)
    return size > 0 && size <= part_bytes_max
  }
  return size === 0 && tag >= (incoming ? 3 : 5) && tag <= 6
}

export class RustPeer implements Peer {
  readonly onDataChannel = new EventOf<Lane>()
  readonly onIceCandidate = new EventOf<unknown>()
  readonly connectionStateChange = new EventOf<string>()
  private meeting: Negotiation = { phase: 'new' }
  private lanes = new Map<number, RustLane>()
  private bytes: Buffer = Buffer.alloc(0)
  private exited: Promise<void>

  private queued_bytes = 0
  private queued_writes = 0

  constructor(private proc: ReturnType<typeof child_start>, readonly whole_frames = false) {
    this.exited = new Promise((resolve) => {
      proc.once('close', () => {
        resolve()
        this.failed()
      })
    })
    proc.stdout.on('data', (data) => this.receive(data))
    proc.stdout.on('error', () => this.failed())
    proc.on('error', () => this.failed())
    proc.stdin.on('error', () => this.failed())
  }

  get connectionState() {
    if (this.meeting.phase === 'closed') return 'closed'
    return this.lanes.size > 0 ? 'connected' : 'new'
  }

  get localDescription() {
    return this.meeting.phase === 'answered' ? this.meeting.answer : null
  }

  private failed() {
    if (this.meeting.phase === 'closed') return
    void this.close()
    this.connectionStateChange.tell('failed')
  }

  private push: Push = (type, data = Buffer.alloc(0)) => {
    if (this.meeting.phase === 'closed') throw new Error('RTC peer closed')
    const size = 5 + data.length
    const word = this.whole_frames && (type === 1 || type === 2) && data.length === 1
    const valid = allowed(type, data.length, this.whole_frames, false)
    if (!valid || (word && line_word(data) !== 'pong')) {
      throw new Error('Invalid RTC frame')
    }
    if (this.queued_bytes + size > queue_bytes_max || this.queued_writes >= queue_writes_max) {
      this.failed()
      throw new Error('RTC helper queue full')
    }
    const header = Buffer.alloc(5)
    header.writeUInt8(type)
    header.writeUInt32BE(data.length, 1)
    // Bun can report writableLength zero with pending pipe writes. Include the
    // incoming write before handing it off. Its callback may be synchronous.
    this.queued_bytes += size
    this.queued_writes++
    this.proc.stdin.write(Buffer.concat([header, data]), (error) => {
      this.queued_bytes -= size
      this.queued_writes--
      if (error) this.failed()
    })
  }

  private receive(data: Buffer) {
    if (this.meeting.phase === 'closed') return
    // Carry only the last incomplete frame across pipe reads.
    this.bytes = this.bytes.length ? Buffer.concat([this.bytes, data]) : data
    while (this.bytes.length >= 5) {
      const size = this.bytes.readUInt32BE(1)
      const type = this.bytes[0]!
      if (!allowed(type, size, this.whole_frames, true)) return this.failed()
      if (this.bytes.length < size + 5) return
      const payload = this.bytes.subarray(5, 5 + size)
      this.bytes = this.bytes.subarray(5 + size)
      if (!this.take(type, payload)) return this.failed()
    }
  }

  private take(type: number, payload: Buffer) {
    const meeting = this.meeting
    if (type === 0 && meeting.phase === 'waiting') {
      const answer = { type: 'answer', sdp: payload.toString() } as const
      this.meeting = { phase: 'answered', answer }
      // A single SDP answer includes the host and reflexive candidates learned
      // before the gather deadline. DirectPeers also needs them for /more and
      // deciding when to rest a slow STUN lookup.
      const lines = answer.sdp.split(/\r?\n/)
      const mid = lines.find((line) => line.startsWith('a=mid:'))?.slice(6)
      for (const line of lines) {
        if (line.startsWith('a=candidate:')) {
          this.onIceCandidate.tell({ candidate: line.slice(2), sdpMid: mid, sdpMLineIndex: 0 })
        }
      }
      meeting.resolve(answer)
      return true
    }
    if (meeting.phase !== 'answered' || type < 1 || type > 6) return false
    const id = type % 2 === 1 ? 1 : 2
    const lane = this.lanes.get(id)
    if (type === 3 || type === 4) {
      if (lane) return false
      const opened = new RustLane(id === 1 ? 'board' : 'live', id, this.push)
      this.lanes.set(id, opened)
      this.onDataChannel.tell(opened)
    } else if (!lane || lane.readyState === 'closed') return false
    else if (type >= 5) lane.end()
    else if (lane.readyState === 'open') {
      if (this.whole_frames && payload.length === 1 && line_word(payload) !== 'ping') return false
      lane.onMessage.tell(payload)
    }
    else return false
    return true
  }

  async setRemoteDescription(offer: { type: 'offer'; sdp: string }) {
    if (this.meeting.phase !== 'new' || offer.sdp.length === 0) throw new Error('Bad offer')
    const bytes = Buffer.from(offer.sdp)
    if (bytes.length > part_bytes_max) throw new Error('Offer too long')
    this.meeting = { phase: 'offered', bytes }
  }

  async createAnswer(): Promise<Answer> {
    const meeting = this.meeting
    if (meeting.phase !== 'offered') throw new Error('No outstanding offer')
    return new Promise((resolve, reject) => {
      this.meeting = { phase: 'waiting', resolve, reject }
      this.push(0, meeting.bytes)
    })
  }

  async setLocalDescription(answer: Answer) {
    if (this.localDescription !== answer) throw new Error('Mismatched answer')
  }

  async addIceCandidate(candidate: { candidate: string }) {
    if (this.meeting.phase !== 'answered') throw new Error('No answer')
    this.push(7, Buffer.from(JSON.stringify(candidate)))
  }

  async close() {
    const meeting = this.meeting
    if (meeting.phase === 'closed') return this.exited
    this.meeting = { phase: 'closed' }
    this.bytes = Buffer.alloc(0)
    if (meeting.phase === 'waiting') meeting.reject(new Error('Peer closed'))
    // Cancellation must not wait behind queued data or the STUN deadline.
    // The child has no durable resources. Only signal this instance while live.
    const running = () => this.proc.pid && this.proc.exitCode === null && !this.proc.signalCode
    if (running() && meeting.phase !== 'new') this.proc.kill('SIGTERM')
    this.proc.stdin.end()
    const timer = setTimeout(() => {
      if (running()) this.proc.kill('SIGKILL')
    }, exit_ms_max)
    for (const lane of this.lanes.values()) lane.end()
    this.lanes.clear()
    await this.exited
    clearTimeout(timer)
  }
}

export async function rust_rtc(binary: string, mode: Mode, whole_frames = false): Promise<Rtc> {
  return {
    connect(stun) {
      return new RustPeer(child_start(binary, mode, stun, whole_frames), whole_frames)
    },
  }
}
