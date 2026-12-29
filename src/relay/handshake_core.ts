// The blind rendezvous worker's judgement, with no clock, network, storage or device list of its
// own: what a visitor may ask for, and what each frame from the Mac means. Cloudflare's part
// (worker.ts) turns requests and sockets into calls here, and does what comes back. The Mac alone
// judges every device and pairing code; a Mac that breaks the rules of its frames is cut off.
// Every handshake server is an address under yink.app, where a page or a script runs as the site's
// own: so the handshake server serves the app's pages and files itself, from the copy of the build
// the Mac names (app_pack.ts), and of a Mac's answers lets through only data, which nothing runs.

import { handshake_carries } from '../shared/handshake_carries'
import type { App } from '../shared/app_pack'
import { assert } from '../shared/assert'
import { board_page_parse } from '../shared/board_session'
import { path_sync } from '../shared/constants'
import {
  device_cookie,
  frame,
  frame_decode,
  frame_encode,
  piece_bytes_max,
  streams_max,
  window_pieces,
  live_message_bytes_max,
  live_message_take,
  close_code_ok,
  reason_cut,
  methods,
  request_head_fits,
  type Frame,
  type Header,
  type Live,
} from '../shared/relay_frames'

export type Visit = {
  readonly method: string
  readonly path: string
  readonly headers: Header[]
  readonly websocket: boolean
  readonly body: boolean
  readonly ip: string
  readonly origin: string | null
  // Whether the browser is opening it as a page, or in a frame, rather than fetching it.
  readonly navigates: boolean
}

export type MacState = {
  readonly app: App | null
  readonly epoch: number
}

export type Refusal = { readonly status: 400 | 404 | 405 | 503; readonly words: string }

export type HandshakeAction =
  | { kind: 'mac'; bytes: Uint8Array }
  | { kind: 'head'; id: number; status: number; headers: Header[] }
  | { kind: 'piece'; id: number; bytes: Uint8Array }
  | { kind: 'end'; id: number }
  | { kind: 'fail'; id: number }
  | { kind: 'pull'; id: number }
  | { kind: 'accept'; id: number; protocol: string | null }
  | { kind: 'live'; id: number; data: string | Uint8Array }
  | { kind: 'shut'; id: number; code: number; reason: string }
  | { kind: 'drop_mac'; reason: string }
  | { kind: 'mac_keep'; state: MacState }
  // The Mac answered a page: the handshake server shows the app's own, with the device's cookie if
  // it set one.
  | { kind: 'page'; id: number; status: number; cookie: string | null }

// What a visitor asks for: the app's page, one of its files, the board's data, or a live
// connection. Only the last two are the Mac's to answer; a page goes by the Mac only for its
// word on the device, which pairs there.
export type Route = 'page' | 'file' | 'data' | 'live'

type LiveHeld = Live & { lost?: boolean }

type Http = {
  kind: 'http'
  page: boolean
  answering: boolean
  uploading: boolean
  send_credit: number // pieces the handshake server may still send the Mac
  recv_room: number // pieces the Mac may still send the handshake server
}

export const nothing_here: Refusal = { status: 404, words: 'Nothing here.' }
export const not_carried: Refusal = {
  status: 404,
  words: 'The handshake server carries nothing of a board: its page asks the computer itself.',
}
export const mac_away: Refusal = {
  status: 503,
  words: 'Your computer is not connected to the handshake server right now. Is it on, and online?',
}
const busy: Refusal = { status: 503, words: 'Busy. Try again in a moment.' }
const unfit: Refusal = { status: 400, words: 'That request is too long or malformed.' }
const not_allowed: Refusal = { status: 405, words: 'Not allowed.' }
export const mac_outdated: Refusal = {
  status: 503,
  words:
    'Update Yink on your computer: its handshake server now serves the app itself, ' +
    'and this computer runs a version from before.',
}

// What a handshake server holds of live messages its Mac has begun and not finished, over all of
// them: two boards at their largest. Cloudflare may run other people's handshake servers in the
// same memory.
const live_held_bytes_max = 2 * live_message_bytes_max
const epoch_max = 0xffff
const seq_max = 0xffff
const partial_live = new Map<string, Set<number>>()

function partial_mark(origin: string, id: number, partial: boolean): void {
  let ids = partial_live.get(origin)
  if (partial) {
    if (ids === undefined) {
      if (partial_live.size >= streams_max) partial_live.delete(partial_live.keys().next().value!)
      ids = new Set()
      partial_live.set(origin, ids)
    }
    if (ids.size >= streams_max) ids.delete(ids.values().next().value!)
    ids.add(id)
    return
  }
  ids?.delete(id)
  if (ids?.size === 0) partial_live.delete(origin)
}

type VisitResult =
  | { refused: Refusal }
  | { file: string; app: App }
  | { id: number; actions: HandshakeAction[] }

export class HandshakeCore {
  private binding: { phase: 'waiting' } | { phase: 'bound'; app: App | null } =
    { phase: 'waiting' }
  private readonly streams = new Map<number, Http | LiveHeld>()
  private epoch = 0
  private seq = 0

  constructor(
    private readonly own_origin: string,
    private direct_seen = false,
  ) {
    const https_origin = /^https:\/\/[a-z0-9]+\.[a-z0-9.-]+$/.test(own_origin)
    assert(https_origin, 'the handshake server has its own origin')
  }

  // After the handshake server slept: the live connections still open, and the Mac socket state
  // (its build and stream-id epoch). Waking advances the epoch past any surviving stream so
  // post-sleep streams never collide with in-flight work on the Mac.
  restore(
    live: readonly number[],
    mac: boolean,
    state: MacState | null,
    partial?: readonly number[],
  ): HandshakeAction[] {
    assert(this.streams.size === 0, 'a handshake server is restored before it serves')
    assert(mac === (state !== null), 'a restored Mac has kept state')
    this.direct_seen ||= state?.app?.direct === true
    for (const id of live) {
      assert(Number.isInteger(id) && id > 0 && id <= 0xffff_ffff, 'a live connection has its id')
    }
    const inherited = new Set<number>(partial ?? partial_live.get(this.own_origin) ?? [])
    partial_live.delete(this.own_origin)
    if (!mac || state === null) {
      this.binding = { phase: 'waiting' }
      this.epoch = 0
      this.seq = 0
      return live.map((id) => ({ kind: 'shut', id, code: 1012, reason: 'The computer went away.' }))
    }
    assert(
      Number.isInteger(state.epoch) && state.epoch >= 0 && state.epoch <= epoch_max,
      'an epoch fits sixteen bits',
    )
    let high = state.epoch
    for (const id of live) high = Math.max(high, id >>> 16)
    if (high >= epoch_max) {
      this.binding = { phase: 'waiting' }
      this.epoch = 0
      this.seq = 0
      const shut: HandshakeAction[] = live.map((id) => ({
        kind: 'shut', id, code: 1012, reason: 'The computer went away.',
      }))
      return [...shut, { kind: 'drop_mac', reason: 'stream ids exhausted' }]
    }
    this.epoch = high + 1
    this.seq = 0
    for (const id of live) {
      this.streams.set(id, {
        kind: 'live',
        phase: 'open',
        parts: [],
        part_bytes: 0,
        ...(inherited.has(id) ? { lost: true } : {}),
      })
    }
    this.binding = { phase: 'bound', app: state.app }
    return [{ kind: 'mac_keep', state: { app: state.app, epoch: this.epoch } }]
  }

  get mac_here(): boolean {
    return this.binding.phase === 'bound'
  }

  get streams_open(): number {
    return this.streams.size
  }

  live_partial(id: number): boolean {
    const stream = this.streams.get(id)
    return stream?.kind === 'live' && stream.parts.length > 0
  }

  // The build the Mac connected now runs, once it has said.
  get app_running(): App | null {
    return this.binding.phase === 'bound' ? this.binding.app : null
  }

  // A Mac came: any streams of one before it end, unanswered, and it says its build anew.
  mac_open(): HandshakeAction[] {
    const actions = this.all_failed()
    this.binding = { phase: 'bound', app: null }
    this.epoch = 0
    this.seq = 0
    assert(this.streams.size === 0, 'a new Mac starts with no streams')
    return [...actions, { kind: 'mac_keep', state: { app: null, epoch: 0 } }]
  }

  mac_closed(): HandshakeAction[] {
    const actions = this.all_failed()
    this.binding = { phase: 'waiting' }
    this.epoch = 0
    this.seq = 0
    return actions
  }

  // A visitor at the handshake server: refused, given one of the app's files, or passed as a
  // stream to the Mac, which alone judges devices and pairing codes.
  visit(v: Visit): VisitResult {
    const writes = v.websocket || (v.method !== 'GET' && v.method !== 'HEAD')

    if (v.path.startsWith('/.relay')) return { refused: nothing_here }

    // A page elsewhere may not write here, nor open a live connection, with this device's key.
    if (writes && v.origin !== this.own_origin) return { refused: nothing_here }

    if (!methods.some((method) => method === v.method)) return { refused: not_allowed }

    if (!request_head_fits(v.method, v.path, v.headers)) return { refused: unfit }

    const route = route_of(v.method, v.path, v.websocket)

    if (route === null) return { refused: not_allowed }

    // The board's data is fetched by its page, never opened as one: a page shows only the app.
    if (route === 'data' && v.navigates) return { refused: nothing_here }

    if (this.binding.phase === 'waiting') return { refused: mac_away }

    const app = this.binding.app

    // A Mac that meets its devices itself is asked for its board by them, never through here.
    const board = route === 'data' || route === 'live'
    const direct = app?.direct === true || (app === null && this.direct_seen)
    if (board && direct && (v.websocket || !handshake_carries(v.method, v.path))) {
      return { refused: not_carried }
    }

    if ((route === 'page' || route === 'file') && app === null) return { refused: mac_outdated }

    if (route === 'file') return { file: v.path.split('?')[0]!, app: app! }

    if (this.streams.size >= streams_max) return { refused: busy }

    const actions: HandshakeAction[] = []
    const id = this.next_stream(actions)
    if (id === null) return { refused: busy }

    if (v.websocket) {
      partial_mark(this.own_origin, id, false)
      this.streams.set(id, { kind: 'live', phase: 'connecting', parts: [], part_bytes: 0 })
      const open = { type: frame.ws_open, id, path: v.path, headers: v.headers } as const
      return { id, actions: [...actions, mac(open)] }
    }

    const stream: Http = {
      kind: 'http',
      page: route === 'page',
      answering: false,
      uploading: v.body,
      send_credit: window_pieces,
      recv_room: window_pieces,
    }
    this.streams.set(id, stream)
    const request = { type: frame.request, id, method: v.method, path: v.path, headers: v.headers }
    actions.push(mac(request as Frame))
    actions.push(v.body ? { kind: 'pull', id } : mac({ type: frame.end, id }))
    return { id, actions }
  }

  private next_stream(extra: HandshakeAction[]): number | null {
    assert(this.binding.phase === 'bound', 'a stream opens only for a bound Mac')
    if (this.seq >= seq_max) {
      if (this.epoch >= epoch_max) return null
      this.epoch += 1
      this.seq = 0
      extra.push({ kind: 'mac_keep', state: { app: this.binding.app, epoch: this.epoch } })
    }
    this.seq += 1
    const id = ((this.epoch << 16) | this.seq) >>> 0
    assert(id > 0 && !this.streams.has(id), 'a new stream has a fresh id')
    return id
  }

  // A piece of a visitor's body, read after a pull.
  visitor_piece(id: number, bytes: Uint8Array): HandshakeAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.uploading) return []
    assert(bytes.length > 0 && bytes.length <= piece_bytes_max, 'the caller cuts pieces')
    assert(stream.send_credit > 0, 'a piece is read only when the Mac has room for it')
    stream.send_credit -= 1
    const actions: HandshakeAction[] = [mac({ type: frame.body, id, bytes })]
    if (stream.send_credit > 0) actions.push({ kind: 'pull', id })
    return actions
  }

  visitor_done(id: number): HandshakeAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.uploading) return []
    stream.uploading = false
    return [mac({ type: frame.end, id })]
  }

  // The visitor went away before the answer ended, or closed its live connection.
  // Removing a live stream always closes its socket too so no socket outlives its stream.
  visitor_gone(id: number, code = 1001, reason = ''): HandshakeAction[] {
    const stream = this.streams.get(id)
    if (stream === undefined) return []
    this.streams.delete(id)
    if (stream.kind === 'live') {
      partial_mark(this.own_origin, id, false)
      const cut = reason_cut(reason)
      const close = close_code_ok(code) ? code : 1001
      const tell = stream.phase === 'connecting'
        ? mac({ type: frame.abort, id })
        : mac({ type: frame.ws_close, id, code: code_sent(code), reason: cut })
      return [tell, { kind: 'shut', id, code: close, reason: cut }]
    }
    return [mac({ type: frame.abort, id })]
  }

  // The visitor has taken a piece of the answer: the Mac may send one more.
  visitor_took(id: number): HandshakeAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') return []
    assert(stream.recv_room < window_pieces, 'only a piece sent is taken')
    stream.recv_room += 1
    return [mac({ type: frame.credit, id, pieces: 1 })]
  }

  // A live message from the visitor, cut into pieces for the Mac.
  visitor_live(id: number, data: string | Uint8Array): HandshakeAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'live' || stream.phase === 'connecting') {
      return [{ kind: 'shut', id, code: 1011, reason: 'The handshake server lost its place.' }]
    }
    const binary = typeof data !== 'string'
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    if (bytes.length > live_message_bytes_max) {
      return this.visitor_gone(id, 1009, 'Too large.')
    }
    const step = piece_bytes_max - 1
    const actions: HandshakeAction[] = []
    for (let at = 0; at === 0 || at < bytes.length; at += step) {
      const piece = bytes.subarray(at, at + step)
      const more = at + step < bytes.length
      actions.push(mac({ type: frame.ws_data, id, binary, more, bytes: piece }))
    }
    return actions
  }

  // A frame from the Mac. Legacy frame.keys from older Macs is accepted and ignored.
  from_mac(data: unknown): HandshakeAction[] {
    if (this.binding.phase === 'waiting') return []
    const f = frame_decode(data)
    if ('refused' in f) return this.violation(f.refused)

    if (f.type === frame.keys) return []

    // A Mac names its build once a connection: a build it runs does not change while it runs.
    if (f.type === frame.app) {
      const direct = f.direct === true
      this.direct_seen ||= direct
      const { app } = this.binding
      const same =
        app?.id === f.app &&
        app.generation === f.generation &&
        (app.direct === true) === direct
      if (app !== null) return same ? [] : this.violation('a second build')
      this.binding.app = direct
        ? { id: f.app, generation: f.generation, direct }
        : { id: f.app, generation: f.generation }
      return [{ kind: 'mac_keep', state: { app: this.binding.app, epoch: this.epoch } }]
    }

    const stream = this.streams.get(f.id)
    // A stream the visitor has left: what the Mac sent before it heard is let fall.
    if (stream === undefined) return []

    if (stream.kind === 'http') return this.http_frame(f, stream)
    return this.live_frame(f, stream)
  }

  private http_frame(f: Frame, stream: Http): HandshakeAction[] {
    const id = f.id
    switch (f.type) {
      case frame.response: {
        if (stream.answering) return this.violation('a second answer')
        stream.answering = true
        if (stream.page) return this.page_answered(id, f.status, f.headers)
        const headers = data_answer(f.status, f.headers)
        if (headers !== null) return [{ kind: 'head', id, status: f.status, headers }]
        // Not data: an honest Mac's mistake, or a page of a Mac's own. It goes no further.
        this.streams.delete(id)
        return [{ kind: 'fail', id }, mac({ type: frame.abort, id })]
      }
      case frame.body:
        if (!stream.answering || stream.recv_room < 1) return this.violation('a piece without room')
        stream.recv_room -= 1
        return [{ kind: 'piece', id, bytes: f.bytes }]
      case frame.end:
        if (!stream.answering) return this.violation('an end without an answer')
        this.streams.delete(id)
        return [{ kind: 'end', id }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'fail', id }]
      case frame.credit: {
        if (stream.send_credit + f.pieces > window_pieces) return this.violation('too much room')
        const was = stream.send_credit
        stream.send_credit += f.pieces
        return was === 0 && stream.uploading ? [{ kind: 'pull', id }] : []
      }
    }
    return this.violation('a frame not for a request')
  }

  private live_frame(f: Frame, stream: LiveHeld): HandshakeAction[] {
    const id = f.id
    switch (f.type) {
      case frame.ws_accept:
        if (stream.phase !== 'connecting') return this.violation('a second accept')
        stream.phase = 'open'
        return [{ kind: 'accept', id, protocol: f.protocol }]
      case frame.ws_data: {
        if (stream.lost === true) {
          this.streams.delete(id)
          partial_mark(this.own_origin, id, false)
          const reason = 'A live message lost its start.'
          return [
            mac({ type: frame.ws_close, id, code: 1011, reason }),
            { kind: 'shut', id, code: 1011, reason },
          ]
        }
        if (this.held_bytes() + f.bytes.length > live_held_bytes_max) {
          return this.violation('too much of its messages held')
        }
        const message = live_message_take(stream, f)
        if (message === null) {
          partial_mark(this.own_origin, id, true)
          return []
        }
        partial_mark(this.own_origin, id, false)
        if ('refused' in message) return this.violation(message.refused)
        return [{ kind: 'live', id, data: message.data }]
      }
      case frame.ws_close:
        this.streams.delete(id)
        partial_mark(this.own_origin, id, false)
        return [{ kind: 'shut', id, code: f.code, reason: f.reason }]
      case frame.abort:
        this.streams.delete(id)
        partial_mark(this.own_origin, id, false)
        return [{ kind: 'shut', id, code: 1011, reason: 'The computer closed it.' }]
    }
    return this.violation('a frame not for a live connection')
  }

  // The Mac's word on a page is its status, and the device cookie if it paired one: what it
  // would show is not shown, and not carried. The handshake server shows the app's page in its
  // place.
  private page_answered(id: number, status: number, headers: readonly Header[]): HandshakeAction[] {
    assert(this.streams.get(id)?.kind === 'http', 'a page is answered on its stream')
    this.streams.delete(id)
    const cookies = headers.flatMap(([name, value]) => {
      const own = name === 'set-cookie' ? cookie_own(value) : null
      return own === null ? [] : [own]
    })
    const cookie = cookies.length === 1 ? cookies[0]! : null
    return [{ kind: 'page', id, status, cookie }, mac({ type: frame.abort, id })]
  }

  private held_bytes(): number {
    let held = 0
    for (const s of this.streams.values()) if (s.kind === 'live') held += s.part_bytes
    assert(held >= 0 && held <= live_held_bytes_max, 'a handshake server holds a bounded amount')
    return held
  }

  private violation(reason: string): HandshakeAction[] {
    return [...this.mac_closed(), { kind: 'drop_mac', reason }]
  }

  private all_failed(): HandshakeAction[] {
    const actions: HandshakeAction[] = []
    for (const [id, stream] of this.streams) {
      if (stream.kind === 'http') actions.push({ kind: 'fail', id })
      else actions.push({ kind: 'shut', id, code: 1012, reason: 'The computer went away.' })
    }
    this.streams.clear()
    partial_live.delete(this.own_origin)
    return actions
  }
}

const mac = (f: Frame): HandshakeAction => ({ kind: 'mac', bytes: frame_encode(f) })

// Which of the four a request is. Null for one that writes to anything but the board's data.
export function route_of(method: string, path: string, websocket: boolean): Route | null {
  assert(path.startsWith('/'), 'a path is absolute')
  const pathname = path.split('?')[0]!
  if (websocket) return 'live'
  if (pathname.startsWith('/api/') || pathname === path_sync) return 'data'
  if (method !== 'GET' && method !== 'HEAD') return null
  if (pathname === '/index.html' || board_page_parse(pathname) !== null) return 'page'
  return 'file'
}

// What a browser may be given as data from a Mac, by type: nothing it would run, nor lay out
// as a page of its own. An SVG is a document with scripts, and is not among them.
const data_types = new Set([
  'application/json',
  'application/octet-stream',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/mpeg',
])

// The headers of a Mac's answer that reach a visitor: what describes the data, and no more.
const data_headers = new Set([
  'accept-ranges',
  'cache-control',
  'content-encoding',
  'content-length',
  'content-range',
  'etag',
  'expires',
  'last-modified',
  'retry-after',
  'vary',
  'x-document-hash',
  'x-take',
  'x-take-phrase',
  'x-take-pieces',
  'x-take-whole',
])

// A Mac's answer to a request for data, as a visitor is given it: or null, for one that is not
// data. No redirect leads elsewhere from a handshake server; a type is one of the data types, said
// once and never guessed at; and a page opened from it anyway runs nothing, in an origin of its
// own. Every handshake server shares tldraw-sync.com, so a cookie set for it would reach every
// other person's handshake server: a Mac may set only the device cookie, which its __Host- name
// keeps to this one address.
export function data_answer(status: number, headers: readonly Header[]): Header[] | null {
  assert(Number.isInteger(status) && status >= 200 && status <= 599, 'a status is an answer')
  if (status >= 300 && status < 400 && status !== 304) return null

  const types = headers.filter(([name]) => name === 'content-type')
  if (types.length > 1) return null
  const type = types[0]?.[1].split(';')[0]!.trim().toLowerCase() ?? 'application/octet-stream'
  if (!data_types.has(type)) return null

  const text = type === 'text/plain' || type === 'application/json'
  const kept: Header[] = [['content-type', text ? `${type}; charset=utf-8` : type]]
  for (const [name, value] of headers) {
    const cookie = name === 'set-cookie' ? cookie_own(value) : null
    if (data_headers.has(name)) kept.push([name, value])
    if (cookie !== null) kept.push(['set-cookie', cookie])
  }
  kept.push(['x-content-type-options', 'nosniff'])
  kept.push(['content-security-policy', "default-src 'none'; sandbox"])
  assert(kept.filter(([name]) => name === 'content-type').length === 1, 'one type')
  assert(kept.every(([n, v]) => n !== 'set-cookie' || v.startsWith(device_cookie)), 'one cookie')
  return kept
}

// A device cookie as the handshake server writes it, from one the Mac set: its token, for this
// address alone, sent only with what this address's own pages ask, for no longer than a browser
// keeps one. A Domain would send it to every address under tldraw-sync.com, were it not for the
// browser's rule for __Host- names: a cookie that names one is no device cookie.
const cookie_age_s_max = 400 * 24 * 3600

function cookie_own(value: string): string | null {
  const [first, ...attributes] = value.split(';').map((part) => part.trim())
  assert(first !== undefined, 'a cookie has a name')
  const token = new RegExp(`^${device_cookie}=([0-9a-f]{64})$`).exec(first)?.[1]
  if (token === undefined || attributes.some((a) => /^domain\s*=/i.test(a))) return null
  const age = attributes.map((a) => /^max-age\s*=\s*(\d{1,10})$/i.exec(a)?.[1]).find(Boolean)
  const kept = age !== undefined && Number(age) <= cookie_age_s_max ? `; Max-Age=${age}` : ''
  const cookie = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure${kept}`
  assert(cookie.startsWith(`${device_cookie}=`) && !/domain/i.test(cookie), 'a cookie of its own')
  return cookie
}

// A visitor's close code as the Mac may be told it: one only a server may send becomes 1001.
const code_sent = (code: number) =>
  close_code_ok(code) && code !== 1011 && code !== 1012 && code !== 1013 && code !== 1014
    ? code
    : 1001
