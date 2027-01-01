import { assert } from '../shared/assert'
import { reason_cut } from '../shared/relay_frames'
import type { App } from '../shared/app_pack'
import { elapsed_monotonic_ms, time_real, type Time, type TimerHandle } from '../shared/time'
import { RelayCarrier } from './relay_carrier'

export { headers_local } from './relay_carrier'

export type RelayOptions = {
  readonly handshake_url: string
  readonly secret: string
  readonly local: string
  readonly app: App
  readonly direct?: boolean
  readonly time?: Time
  readonly log: (line: string) => void
  readonly lost?: () => void
  readonly connect?: (url: string, headers: Record<string, string>) => WebSocket
}

type SocketOptions = { headers?: Record<string, string>; protocols?: string[] }
const SocketWithHeaders = WebSocket as unknown as new (url: string, o: SocketOptions) => WebSocket

const ping_ms = 25_000
const dial_ms_max = 20_000
const silent_ms_max = 70_000
const backoff_ms_min = 1000
const backoff_ms_max = 60_000

type Connection =
  | { phase: 'idle' | 'closed' }
  | { phase: 'dialing'; socket: WebSocket; since_ms: number }
  | { phase: 'connected'; socket: WebSocket; heard_ms: number }
  | { phase: 'backoff'; retry: TimerHandle }

export class RelayClient {
  private readonly carrier: RelayCarrier
  private readonly time: Time
  private connection: Connection = { phase: 'idle' }
  private backoff_ms = backoff_ms_min
  private pinger: TimerHandle

  constructor(private readonly options: RelayOptions) {
    const url = options.handshake_url
    assert(url.startsWith('wss://') || url.startsWith('ws://'), 'a handshake server')
    assert(/^[0-9a-f]{64}$/.test(options.secret), 'the handshake server is called with its secret')
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(options.local), 'the relay listener is on loopback')
    const digest = /^[0-9a-f]{64}$/.test(options.app.id)
    assert(digest, 'the handshake server is told a build by its digest')
    this.time = options.time ?? time_real
    this.carrier = new RelayCarrier({
      local: options.local,
      send: (bytes) => {
        const call = this.connection
        if (call.phase === 'connected' && call.socket.readyState === WebSocket.OPEN) {
          call.socket.send(bytes as Uint8Array<ArrayBuffer>)
        }
      },
      left: (reason) => this.left(reason),
    })
    const tick = () => {
      this.pinger = this.time.timeout_set(tick, ping_ms, true)
      this.ping()
    }
    this.pinger = this.time.timeout_set(tick, ping_ms, true)
    this.call()
  }

  get up(): boolean {
    const call = this.connection
    return call.phase === 'connected' && call.socket.readyState === WebSocket.OPEN
  }

  stop(): void {
    const call = this.connection
    if (call.phase === 'closed') return
    this.time.timeout_clear(this.pinger)
    if (call.phase === 'backoff') this.time.timeout_clear(call.retry)
    this.dropped('closed')
    assert(!('socket' in this.connection), 'a stopped client calls no handshake server')
    assert(this.carrier.core.streams_open === 0, 'a stopped client carries nothing')
  }

  private call(): void {
    assert(this.connection.phase === 'idle', 'one call to the handshake server at a time')
    assert(this.carrier.core.streams_open === 0, 'a new call starts with nothing carried')

    const headers = { authorization: `Bearer ${this.options.secret}` }
    const connect = this.options.connect ?? ((url, h) => new SocketWithHeaders(url, { headers: h }))
    const socket = connect(this.options.handshake_url, headers)
    socket.binaryType = 'arraybuffer'
    this.connection = { phase: 'dialing', socket, since_ms: elapsed_monotonic_ms(this.time) }
    socket.onopen = () => {
      const call = this.connection
      if (call.phase !== 'dialing' || call.socket !== socket) return
      const heard_ms = elapsed_monotonic_ms(this.time)
      this.connection = { phase: 'connected', socket, heard_ms }
      this.backoff_ms = backoff_ms_min
      this.options.log('handshake: open, reachable from any network')
      const { id, generation } = this.options.app
      this.carrier.act(this.carrier.core.app(id, generation, this.options.direct === true))
    }
    socket.onmessage = (event) => {
      const call = this.connection
      if (call.phase !== 'connected' || call.socket !== socket) return
      call.heard_ms = elapsed_monotonic_ms(this.time)
      if (typeof event.data === 'string') return
      this.carrier.heard(new Uint8Array(event.data as ArrayBuffer))
    }
    socket.onclose = (event) => {
      const call = this.connection
      if (!('socket' in call) || call.socket !== socket) return
      const opened = call.phase === 'connected'
      if (opened) {
        this.options.log(`handshake: closed (${closed_why(event)}), calling again`)
      }
      this.dropped('idle')
      if (!opened) this.options.lost?.()
      if (this.connection.phase === 'idle') this.later()
    }
  }

  private dropped(phase: 'idle' | 'closed'): void {
    const call = this.connection
    if (call.phase === 'closed') return
    this.connection = { phase }
    if (!('socket' in call)) return
    const { socket } = call
    assert(!('socket' in this.connection), 'release the call before closing its socket')
    socket.onopen = socket.onmessage = socket.onclose = null
    try {
      socket.close(1000)
    } catch {
    }
    this.carrier.closed()
    assert(this.carrier.core.streams_open === 0, 'nothing is carried without the handshake server')
  }

  private later(): void {
    if (this.connection.phase === 'closed' || this.connection.phase === 'backoff') return
    assert(this.connection.phase === 'idle', 'the previous call is over before another')
    const wait = Math.round(this.backoff_ms * (0.8 + Math.random() * 0.4))
    this.backoff_ms = Math.min(this.backoff_ms * 2, backoff_ms_max)
    assert(this.backoff_ms >= backoff_ms_min && this.backoff_ms <= backoff_ms_max, 'a bounded wait')
    assert(wait > 0 && wait < 2 * backoff_ms_max, 'the wait itself stays near its bound')
    const retry = this.time.timeout_set(() => {
      const call = this.connection
      if (call.phase !== 'backoff' || call.retry !== retry) return
      this.connection = { phase: 'idle' }
      this.call()
    }, wait)
    this.connection = { phase: 'backoff', retry }
  }

  private ping(): void {
    const call = this.connection

    if (call.phase === 'dialing') {
      assert(call.since_ms >= 0, 'a dial starts at a known time')
      const dialing_ms = elapsed_monotonic_ms(this.time) - call.since_ms
      assert(dialing_ms >= 0, 'a dial is measured from its start')
      if (dialing_ms > dial_ms_max) {
        this.options.log('handshake: silent, calling again')
        this.dropped('idle')
        this.options.lost?.()
        if (this.connection.phase === 'idle') this.later()
      }
      return
    }

    if (call.phase !== 'connected' || call.socket.readyState !== WebSocket.OPEN) return
    assert(Number.isFinite(call.heard_ms), 'the current call opened at a known time')
    const silent_ms = elapsed_monotonic_ms(this.time) - call.heard_ms
    assert(silent_ms >= 0, 'silence is measured since the last frame')
    if (silent_ms > silent_ms_max) {
      this.options.log('handshake: silent, calling again')
      this.dropped('idle')
      this.later()
      return
    }
    call.socket.send('ping')
  }

  private left(reason: string): void {
    assert(reason.length > 0, 'leaving says why')
    this.options.log(`handshake: left, ${reason}`)
    if (!('socket' in this.connection)) return
    this.dropped('idle')
    this.later()
  }
}

export function closed_why(event: { code: number; reason: string }): string {
  const reason = reason_cut(event.reason).replace(/[^\x20-\x7e]/g, ' ').trim()
  return reason === '' ? String(event.code) : `${event.code}: ${reason}`
}
