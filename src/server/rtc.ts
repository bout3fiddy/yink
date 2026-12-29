// Each admitted meeting owns one helper. The browser uses its native WebRTC.
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { assert } from '../shared/assert'
import { line_word, part_bytes_max, whole_bytes_max } from '../shared/line_parts'
import type { Rtc } from './direct'

type Peer = ReturnType<Rtc['connect']>
type Lane = Parameters<Parameters<Peer['onDataChannel']['subscribe']>[0]>[0]

const queue_bytes_max = 8 * 1024 * 1024
const queue_writes_max = 4096
const exit_ms_max = 5000
// A helper told to say goodbye has this long to have said it: a restart waits for no more.
export const leave_ms_max = 300

class EventOf<T> {
  private callback: (value: T) => void = () => {}
  subscribe(callback: (value: T) => void) {
    assert(typeof callback === 'function', 'a listener can be called')
    this.callback = callback
  }
  tell(value: T) {
    assert(value !== undefined, 'a peer event has a value')
    this.callback(value)
  }
}

class RustLane implements Lane {
  readonly onMessage = new EventOf<Buffer | string>()
  readonly stateChanged = new EventOf<string>()
  readyState = 'open'
  constructor(readonly label: string, private id: number, private push: Push) {
    assert(id === 1 || id === 2, 'only a board and a live lane')
    assert(label === (id === 1 ? 'board' : 'live'), 'each lane has its own pipe tag')
  }
  send(data: Buffer) {
    if (this.readyState !== 'open' || data.length === 0) throw new Error('Invalid RTC send')
    assert(Buffer.isBuffer(data), 'the host sends bytes')
    this.push(this.id, data)
  }
  close() {
    if (this.readyState !== 'open') return
    this.readyState = 'closing'
    assert(this.id + 4 === 5 || this.id + 4 === 6, 'a close uses the matching lane tag')
    this.push(this.id + 4)
  }
  end() {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.stateChanged.tell('closed')
    assert(this.readyState === 'closed', 'a closed lane cannot reopen during a callback')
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
  assert(path.isAbsolute(binary), 'a peer never resolves a command through PATH')
  assert(mode === 'network' || mode === 'loopback', 'a fixed network policy per process')
  const args = [mode === 'network' ? '--network' : '--loopback']
  if (stun.length) {
    if (mode !== 'network' || stun.length !== 1 || stun[0] !== 'stun:stun.cloudflare.com:3478') {
      throw new Error('Unsupported RTC server')
    }
    args.push('--stun')
  }
  if (whole_frames) args.push('--frames')
  return launch(binary, args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] })
}

function allowed(tag: number, size: number, whole: boolean, incoming: boolean) {
  assert(Number.isSafeInteger(size) && size >= 0, 'pipe sizes count bytes')
  assert(whole_bytes_max >= part_bytes_max, 'a joined frame can hold a full part')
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
  private exited: Promise<boolean>

  // The helper reports presence only. Older helpers leave the observation unknown.
  private observed = false
  private received = false
  private replied = false

  checks() {
    return this.observed ? { received: this.received, replied: this.replied } : undefined
  }

  private queued_bytes = 0
  private queued_writes = 0

  constructor(private proc: ReturnType<typeof child_start>, readonly whole_frames = false) {
    if (!proc.stdin || !proc.stdout) {
      // A launch with no descriptors can report its error on the next tick. There is no
      // complete peer for that callback to close. Retire only resources that were created.
      proc.on('error', () => undefined)
      proc.stdin?.destroy()
      proc.stdout?.destroy()
      if (proc.pid && proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL')
      throw new Error('RTC peer pipes unavailable')
    }
    assert(typeof proc.stdin.write === 'function', 'the parent has a writable pipe')
    assert(typeof whole_frames === 'boolean', 'the host selects one codec at startup')
    this.exited = new Promise((resolve) => {
      proc.once('close', (code) => {
        resolve(code === 0)
        this.failed()
      })
    })
    proc.stderr?.on('error', () => { this.observed = false })
    proc.stderr?.on('data', (data: Buffer) => {
      for (const byte of data) {
        if (byte === 1) this.observed = true
        if (byte === 2) this.received = true
        if (byte === 3) this.replied = true
      }
    })
    proc.stdout.on('data', (data) => this.receive(data))
    proc.stdout.on('error', () => this.failed())
    proc.on('error', () => this.failed())
    proc.stdin.on('error', () => this.failed())
  }

  get connectionState() {
    if (this.meeting.phase === 'closed') return 'closed'
    assert(this.lanes.size <= 2, 'a meeting has at most two lanes')
    return this.lanes.size > 0 ? 'connected' : 'new'
  }

  get localDescription() {
    return this.meeting.phase === 'answered' ? this.meeting.answer : null
  }

  private failed() {
    if (this.meeting.phase === 'closed') return
    void this.close().catch(() => undefined)
    assert(this.connectionState === 'closed', 'retire before notifying the owner')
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
    assert(this.queued_bytes <= queue_bytes_max, 'pending bytes include the header')
    assert(this.queued_writes <= queue_writes_max, 'each pending callback consumes a slot')
    this.proc.stdin.write(Buffer.concat([header, data]), (error) => {
      assert(this.queued_writes > 0, 'a write settles once')
      assert(this.queued_bytes >= size, 'only pending bytes are released')
      this.queued_bytes -= size
      this.queued_writes--
      if (error) this.failed()
    })
  }

  private receive(data: Buffer) {
    if (this.meeting.phase === 'closed') return
    assert(Buffer.isBuffer(data), 'the pipe has no text decoder')
    assert(this.bytes.length < 5 + whole_bytes_max, 'at most one incomplete message')
    // Carry only the last incomplete frame across pipe reads.
    this.bytes = this.bytes.length ? Buffer.concat([this.bytes, data]) : data
    while (this.bytes.length >= 5) {
      const size = this.bytes.readUInt32BE(1)
      const type = this.bytes[0]!
      if (!allowed(type, size, this.whole_frames, true)) return this.failed()
      assert(size <= whole_bytes_max, 'a frame waited for has a bounded length')
      if (this.bytes.length < size + 5) return
      const payload = this.bytes.subarray(5, 5 + size)
      this.bytes = this.bytes.subarray(5 + size)
      if (!this.take(type, payload)) return this.failed()
    }
  }

  private take(type: number, payload: Buffer) {
    const meeting = this.meeting
    if (type === 0 && meeting.phase === 'waiting') {
      assert(payload.length <= part_bytes_max, 'an answer fits in the control budget')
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
    assert((type <= 2) === (payload.length > 0), 'only a message carries bytes')
    const id = type % 2 === 1 ? 1 : 2
    const lane = this.lanes.get(id)
    if (type === 3 || type === 4) {
      if (lane) return false
      const opened = new RustLane(id === 1 ? 'board' : 'live', id, this.push)
      assert(this.lanes.size < 2, 'a free lane is available')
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
    assert(offer.type === 'offer', 'only the page initiates the meeting')
    assert(this.lanes.size === 0, 'no channels before the offer')
    const bytes = Buffer.from(offer.sdp)
    if (bytes.length > part_bytes_max) throw new Error('Offer too long')
    this.meeting = { phase: 'offered', bytes }
  }

  async createAnswer(): Promise<Answer> {
    const meeting = this.meeting
    if (meeting.phase !== 'offered') throw new Error('No outstanding offer')
    assert(meeting.bytes.length <= part_bytes_max, 'the offer fits a control frame')
    assert(this.localDescription === null, 'an offer has one pending answer')
    return new Promise((resolve, reject) => {
      this.meeting = { phase: 'waiting', resolve, reject }
      this.push(0, meeting.bytes)
    })
  }

  async setLocalDescription(answer: Answer) {
    assert(answer.type === 'answer', 'the peer only answers')
    if (this.localDescription !== answer) throw new Error('Mismatched answer')
  }

  async addIceCandidate(candidate: { candidate: string }) {
    if (this.meeting.phase !== 'answered') throw new Error('No answer')
    assert(this.localDescription !== null, 'places follow the answer')
    this.push(7, Buffer.from(JSON.stringify(candidate)))
  }

  async close() {
    assert(exit_ms_max > 0, 'a helper cut off is given time to be gone')
    await this.retire(0)
  }

  // Closes as `close` does, but the helper goes by itself, telling the page as it does: the
  // page then looks for its computer at once. Killed, it says nothing, and an iPhone holds on
  // to the dead connection for some 18 seconds.
  async leave() {
    assert(leave_ms_max < exit_ms_max, 'a goodbye is shorter than an exit')
    await this.retire(this.meeting.phase === 'answered' ? leave_ms_max : 0)
  }

  private async retire(grace_ms: number) {
    assert(grace_ms === 0 || grace_ms === leave_ms_max, 'cut off, or let say goodbye')
    const meeting = this.meeting
    if (meeting.phase === 'closed') {
      await this.exited
      return
    }
    this.meeting = { phase: 'closed' }
    this.bytes = Buffer.alloc(0)
    if (meeting.phase === 'waiting') meeting.reject(new Error('Peer closed'))
    // Cancellation must not wait behind queued data or the STUN deadline.
    // The child has no durable resources. Only signal this instance while live.
    const running = () => this.proc.pid && this.proc.exitCode === null && !this.proc.signalCode
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = (ms: number, run: () => void) => void (timer = setTimeout(run, ms))
    const stop = () => {
      if (running() && meeting.phase !== 'new') this.proc.kill('SIGTERM')
      later(exit_ms_max - grace_ms, () => {
        if (running()) this.proc.kill('SIGKILL')
      })
    }
    if (grace_ms === 0) stop()
    else later(grace_ms, stop)
    // The end of its input is the helper's word to close the connection and go.
    this.proc.stdin.end()
    assert(timer !== undefined, 'a helper that will not go is ended')
    for (const lane of this.lanes.values()) lane.end()
    this.lanes.clear()
    assert(this.localDescription === null, 'a retired peer has no answer')
    assert(this.connectionState === 'closed', 'a callback cannot resurrect a meeting')
    const clean = await this.exited
    clearTimeout(timer)
    // Only the preflight probe closes before an offer. It must actually bind and exit cleanly
    // before the handshake server may stop carrying this board.
    if (meeting.phase === 'new' && !clean) throw new Error('RTC peer unavailable')
    assert(this.bytes.length === 0 && !this.lanes.size, 'no retained lanes or reads after exit')
  }
}

// Check once before choosing a peer, outside a meeting. An incompatible binary, missing
// runtime library or failed launch leaves the original peer available. No network or secrets.
export function rtc_compatible(binary: string): boolean {
  assert(path.isAbsolute(binary), 'only an installed program')
  const result = spawnSync(binary, ['--check'], {
    env: {}, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000, maxBuffer: 128,
  })
  if (result.error || result.status !== 0) return false
  assert(Buffer.isBuffer(result.stdout), 'the helper returned its protocol version as bytes')
  return result.stdout.toString() === 'yink-rtc-1\n'
}

export async function rust_rtc(binary: string, mode: Mode, whole_frames = false): Promise<Rtc> {
  assert(path.isAbsolute(binary), 'the helper belongs to this build')
  assert(queue_bytes_max > whole_bytes_max + 5, 'even the largest frame fits with its header')
  return {
    connect(stun) {
      assert(Array.isArray(stun), 'the host provides the discovery servers')
      assert(mode === 'network' || stun.length === 0, 'a local peer never asks outside')
      return new RustPeer(child_start(binary, mode, stun, whole_frames), whole_frames)
    },
  }
}
