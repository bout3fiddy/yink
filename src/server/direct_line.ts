import { assert } from '../shared/assert'
import {
  PartsJoiner,
  line_pong,
  line_silent_ms_max,
  line_word,
  parts_cut,
  whole_bytes_max,
} from '../shared/line_parts'
import { Lanes, type Lane } from '../shared/line_lanes'
import { device_cookie, streams_max, type Header } from '../shared/relay_frames'
import { RelayCarrier } from './relay_carrier'

export type LineOptions = {
  readonly local: string
  readonly origin: string
  readonly device: string
  readonly whole_frames?: boolean
  readonly send: (part: Uint8Array, lane: Lane) => void
  readonly drop: (reason: string) => void
  readonly now_ms: () => number
}

const stamped = new Set(['cookie', 'origin', 'authorization', 'x-board-device', 'x-board-guest'])

export function line_head(headers: readonly Header[], device: string, origin: string): Header[] {
  assert(/^[0-9a-f]{64}$/.test(device), 'a line is opened for a device by its token')
  assert(origin.startsWith('https://'), 'a line is opened from a page of the handshake server')
  const theirs = (name: string) => name.startsWith('sec-fetch-') || name.startsWith('x-relay-')
  const kept = headers.filter(([name]) => !stamped.has(name) && !theirs(name))
  const head: Header[] = [...kept, ['cookie', `${device_cookie}=${device}`], ['origin', origin]]
  assert(head.filter(([name]) => name === 'cookie').length === 1, 'one device, said once')
  assert(head.filter(([name]) => name === 'origin').length === 1, 'one origin, said once')
  return head
}

export class DirectLine {
  private readonly carrier: RelayCarrier
  private readonly joiners = { board: new PartsJoiner(), live: new PartsJoiner() }
  private readonly lanes = new Lanes()
  private heard_ms: number
  private over = false

  constructor(private readonly options: LineOptions) {
    assert(/^[0-9a-f]{64}$/.test(options.device), 'a line has its device')
    assert(options.origin.startsWith('https://'), 'a line has the origin of its page')
    this.heard_ms = options.now_ms()
    this.carrier = new RelayCarrier({
      direct: true,
      local: options.local,
      send: (bytes) => {
        if (this.over) return
        const lane = this.lanes.sent(bytes, false)
        if (options.whole_frames) return options.send(bytes, lane)
        for (const part of parts_cut(bytes)) options.send(part, lane)
      },
      left: (reason) => this.end(reason),
      head: (headers) => line_head(headers, options.device, options.origin),
      streams: 2 * streams_max,
    })
  }

  get device(): string {
    return this.options.device
  }

  get ended(): boolean {
    return this.over
  }

  get live_streams(): number {
    assert(this.lanes.live_streams <= 4 * streams_max, 'the streams kept are bounded')
    return this.lanes.live_streams
  }

  heard(part: Uint8Array, lane: Lane = 'board'): void {
    if (this.over) return
    assert(part instanceof Uint8Array, 'a message is bytes')
    this.heard_ms = this.options.now_ms()
    const word = line_word(part)

    if (word === 'ping') return this.options.send(line_pong, 'board')
    if (word === 'pong') return this.end('a pong from a page')

    const whole = this.options.whole_frames ? part : this.joiners[lane].take(part)

    if (whole === null) return
    if (!(whole instanceof Uint8Array)) return this.end(whole.refused)

    if (whole.length < 5 || whole.length > whole_bytes_max) return this.end('a frame size')
    this.lanes.heard(whole, lane)
    this.carrier.heard(whole)
  }

  silent(): boolean {
    assert(line_silent_ms_max > 0, 'silence is measured against a bound')
    const quiet_ms = this.options.now_ms() - this.heard_ms
    assert(Number.isFinite(quiet_ms), 'silence is a length of time')
    return !this.over && quiet_ms > line_silent_ms_max
  }

  end(reason: string | null = null): void {
    if (this.over) return
    this.over = true
    this.carrier.closed()
    assert(this.carrier.core.streams_open === 0, 'an ended line carries nothing')
    if (reason !== null) this.options.drop(reason)
  }
}
