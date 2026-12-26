// The small program a release of Yink brings for its own side of a meeting (`native/rtc`): one
// meeting for each, asked and answered over its input and output in the same frames, and ending at
// whatever the real one ends at.

import { parts_cut, part_bytes_max, PartsJoiner } from '../../shared/line_parts'
import type { Lane, Meetings, Peer } from '../outside/meetings'
import type { Network } from '../outside/network'
import type { Program } from '../outside/program'
import type { Stand } from '../outside/programs'

const says = 'yink-rtc-1\n'
const frame_bytes_max = 5 + 64 * 1024
const gather_ms_max = 2000
// How many parts may come by the second channel before the first is open.
const early_parts_max = 32
const labels = ['board', 'live']

export function rtc_stand(network: Network): Stand {
  return {
    answer: ({ args }) => args.join(' ') === '--check'
      ? { code: 0, stdout: says } : { code: 1, stderr: 'RTC peer failed\n' },
    live: (program) => {
      if (network.meetings === null) throw program.not_simulated('a meeting of two computers')
      new RtcProgram(program, network.meetings).start()
    },
  }
}

class RtcProgram {
  private readonly args: readonly string[]
  // Whether it joins and cuts the parts of a frame itself.
  private readonly whole: boolean
  private phase: 'new' | 'gathering' | 'active' | 'done' = 'new'
  private bytes: Buffer = Buffer.alloc(0)
  private peer: Peer | null = null
  private readonly lanes: (Lane | null)[] = [null, null]
  private readonly joiners = [new PartsJoiner(), new PartsJoiner()]
  private early = 0
  private input: 'open' | 'ended' = 'open'

  constructor(private readonly program: Program, private readonly meetings: Meetings) {
    this.args = program.options.argv.slice(1)
    this.whole = this.args.at(-1) === '--frames'
  }

  start(): void {
    const { program } = this
    const [mode] = this.args
    if (mode === '--check') {
      program.output(1, Buffer.from(says))
      return program.finish({ code: 0, signal: null, error: null })
    }
    if (mode !== '--network' || program.computer.host.reach === 'down') return this.failed()
    // Killed, it tells the page nothing.
    program.closing(() => {
      if (this.peer !== null) this.meetings.close(this.peer, false)
    })
    program.output(2, Buffer.from([1]))
    const { stdin } = program.globals().process as { stdin: NodeJS.ReadableStream }
    stdin.on('data', (bytes: Buffer) => {
      this.bytes = Buffer.concat([this.bytes, bytes])
      this.read()
    })
    stdin.on('end', () => {
      this.input = 'ended'
      this.read()
    })
  }

  private failed(): void {
    this.end(1)
  }

  private end(code: number): void {
    if (this.phase === 'done') return
    this.phase = 'done'
    if (this.peer !== null) this.meetings.close(this.peer)
    if (code !== 0) this.program.output(2, Buffer.from('RTC peer failed\n'))
    const { clock, random } = this.program.computer
    clock.after(1 + random.below(20), this.program, () =>
      this.program.finish({ code, signal: null, error: null }))
  }

  private say(kind: number, data: Uint8Array = new Uint8Array(0)): void {
    if (this.phase === 'done') return
    const head = Buffer.alloc(5)
    head.writeUInt8(kind)
    head.writeUInt32BE(data.length, 1)
    this.program.output(1, Buffer.concat([head, data]))
  }

  // One frame after another, and none while it finds out where it is.
  private read(): void {
    while (this.phase !== 'gathering' && this.phase !== 'done' && this.bytes.length >= 5) {
      const kind = this.bytes[0]!
      const size = this.bytes.readUInt32BE(1)
      if (size > frame_bytes_max) return this.failed()
      if (this.bytes.length < 5 + size) break
      const body = new Uint8Array(this.bytes.subarray(5, 5 + size))
      this.bytes = this.bytes.subarray(5 + size)
      this.heard(kind, body)
    }
    if (this.input === 'ended' && this.phase !== 'gathering') this.end(0)
  }

  private heard(kind: number, body: Uint8Array): void {
    const text = () => new TextDecoder().decode(body)
    if (kind === 0 && this.phase === 'new' && body.length > 0) return this.offered(text())
    if (this.phase !== 'active' || this.peer === null) return this.failed()
    if (kind === 7) {
      const { candidate = '' } = JSON.parse(text()) as { candidate?: string }
      return this.meetings.place_known(this.peer, candidate)
    }
    const at = kind === 1 || kind === 5 ? 0 : kind === 2 || kind === 6 ? 1 : null
    const lane = at === null ? null : this.lanes[at]!
    if (at === null || lane === null) return this.failed()
    if (kind >= 5) {
      this.lanes[at] = null
      lane.on_close = () => {}
      lane.close()
      return this.say(5 + at)
    }
    if (lane.state !== 'open') return
    const word = body.length === 1
    if (this.whole && (word ? body[0] !== 3 : body.length < 5)) return this.failed()
    for (const part of this.whole && !word ? parts_cut(body) : [body]) lane.send(part)
  }

  private offered(words: string): void {
    const { meetings, program } = this
    if (words.split(/\r?\n/).filter((line) => line.startsWith('m=')).length !== 1) {
      return this.failed()
    }
    this.phase = 'gathering'
    const peer = this.peer = meetings.peer(program.place, false)
    peer.on_lane = (lane) => this.opened(lane)
    peer.on_state = (state) => {
      if (state === 'connected') program.output(2, Buffer.from([2, 3]))
      if (state === 'failed' || state === 'closed') this.failed()
    }
    const answered = () => {
      if (this.phase !== 'gathering') return
      if (peer.places.length === 0) return this.failed()
      this.phase = 'active'
      this.say(0, Buffer.from(meetings.words(peer, 'active')))
      this.read()
    }
    // An address of its own as seen from outside is enough to answer with.
    peer.on_place = (line) => {
      if (line === null || (line.includes(' typ srflx ') && !line.includes(':: '))) answered()
    }
    program.computer.clock.after(gather_ms_max, program, answered)
    meetings.hears(peer, words)
    meetings.gather(peer, this.args.includes('--stun'))
  }

  private opened(lane: Lane): void {
    const at = labels.indexOf(lane.label)
    if (at < 0 || this.lanes[at] !== null) return this.failed()
    this.lanes[at] = lane
    this.say(3 + at)
    lane.on_close = () => {
      if (this.lanes[at] !== lane) return
      this.lanes[at] = null
      this.joiners[at] = new PartsJoiner()
      this.say(5 + at)
    }
    lane.on_message = (part) => {
      if (typeof part === 'string' || part.length === 0 || part.length > part_bytes_max) {
        return this.failed()
      }
      if (!this.whole) return this.say(1 + at, part)
      if (this.lanes[0] === null && ++this.early > early_parts_max) return this.failed()
      if (part.length === 1 && part[0] === 2) return this.say(1 + at, part)
      const frame = this.joiners[at]!.take(part)
      if (frame === null) return
      if (!(frame instanceof Uint8Array) || frame.length < 5) return this.failed()
      this.say(1 + at, frame)
    }
  }
}
