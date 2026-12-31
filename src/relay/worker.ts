import { time_real, type Time } from '../shared/time'
import type { App } from '../shared/app_pack'
import {
  cookie_read,
  device_cookie,
  frame,
  frame_decode,
  headers_crossing,
} from '../shared/relay_frames'
import { piece_bytes_max } from '../shared/relay_frames'
import {
  app_builds,
  app_file,
  app_page,
  app_pack,
  direct_said,
  mac_state_said,
} from './handshake_app'
import { build_unknown, handshake_headers } from './handshake_app'
import { pair_first } from './handshake_app'
import type { AppEnv, Builds } from './handshake_app'
import { HandshakeCore, mac_outdated, nothing_here } from './handshake_core'
import type { HandshakeAction, MacState, Refusal } from './handshake_core'

export const handshake_label_pattern = /^[a-km-np-z2-9]{26}$/

type Env = AppEnv & {
  readonly DOORS: DurableObjectNamespace
  readonly NAMES: { get(key: string): Promise<string | null> }
  readonly ZONE_NAME: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const label = url.hostname.endsWith(`.${env.ZONE_NAME}`)
      ? url.hostname.slice(0, -(env.ZONE_NAME.length + 1))
      : ''

    if (!handshake_label_pattern.test(label) || url.protocol !== 'https:') {
      return refusal(nothing_here)
    }

    const handshake = env.DOORS.get(env.DOORS.idFromName(label))
    const origin = `https://${url.hostname}`

    if (url.pathname === '/.relay/mac') {
      const authorization = request.headers.get('authorization') ?? ''
      const secret = /^Bearer ([0-9a-f]{64})$/.exec(authorization)?.[1]
      const websocket = request.headers.get('upgrade')?.toLowerCase() === 'websocket'

      if (secret === undefined || !websocket || !(await handshake_owned(env, label, secret))) {
        return refusal(nothing_here)
      }

      return handshake.fetch('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': origin },
      })
    }

    const shown = cookie_read(request.headers.get('cookie'), device_cookie) !== null
    const code =
      (request.method === 'GET' || request.method === 'HEAD') &&
      /^[0-9a-f]{32}$/.test(url.searchParams.get('device') ?? '')
    if (!shown && !code) return refusal(nothing_here)

    const site = request.headers.get('sec-fetch-site')
    const navigates = request.headers.get('sec-fetch-mode') === 'navigate'
    if ((site === 'same-site' || site === 'cross-site') && !navigates) return refusal(nothing_here)

    const headers = new Headers(request.headers)
    for (const name of [...headers.keys()]) if (name.startsWith('x-relay-')) headers.delete(name)
    headers.set('x-relay-origin', origin)
    headers.set('x-relay-ip', request.headers.get('cf-connecting-ip') ?? 'unknown')
    return handshake.fetch(new Request(request, { headers }))
  },
}

async function handshake_owned(env: Env, label: string, secret: string): Promise<boolean> {
  const stored = await env.NAMES.get(`door:${label}`)
  if (stored === null) return false
  const entry = JSON.parse(stored) as { secret_sha256?: unknown }
  return typeof entry.secret_sha256 === 'string' && entry.secret_sha256 === (await sha256(secret))
}

type Answer =
  | { status: number; headers: [string, string][] }
  | { page: { status: number; cookie: string | null } }
  | null

type Pending = {
  reply: { phase: 'pending'; answered: (answer: Answer) => void } | { phase: 'streaming' }
  writer: WritableStreamDefaultWriter<Uint8Array>
  reader: ReadableStreamDefaultReader<Uint8Array> | null
  leftover: Uint8Array | null
}

const accept_wait_ms = 15_000

export class Door {
  private core: HandshakeCore | null = null
  private origin: string | null = null
  private direct_seen = false
  private direct_kept = false
  private budget_text = ''
  private budget_saving: Promise<void> = Promise.resolve()
  private readonly pending = new Map<number, Pending>()
  private readonly builds: Builds = app_builds()
  private readonly opening = new Map<number, (protocol: string | null | undefined) => void>()
  private readonly live_token = new Map<number, number>()
  private readonly socket_token = new WeakMap<WebSocket, number>()
  private token_seq = 0

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
    private readonly time: Time = time_real,
  ) {
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    void ctx.blockConcurrencyWhile(async () => {
      const origin = await ctx.storage.get<string>('origin')
      const macs = this.ctx.getWebSockets('mac')
      const said = mac_state_said(macs.map((ws) => ws.deserializeAttachment()))
      this.direct_kept = (await ctx.storage.get<boolean>('direct')) === true
      this.direct_seen = this.direct_kept || said?.app?.direct === true
      const kept_budget = await ctx.storage.get<unknown>('builds')
      const migrated = budget_restored(this.builds, kept_budget, this.time.now_ms())
      this.budget_text = migrated ? '' : JSON.stringify(budget_of(this.builds))
      this.origin = origin ?? null
      await ctx.storage.delete?.('keys')
      await ctx.storage.delete?.('keys_recovered')
      if (origin !== undefined) this.core_make(origin)
      await this.direct_save()
    })
  }

  private open_sockets(tag?: string): WebSocket[] {
    return this.ctx.getWebSockets(tag).filter((ws) => ws.readyState === WebSocket.OPEN)
  }

  private core_make(origin: string): HandshakeCore {
    if (this.core !== null) return this.core
    const kept = this.ctx.getWebSockets('mac').map((ws) => ws.deserializeAttachment())
    this.direct_seen ||= direct_said(kept)
    const core = new HandshakeCore(origin, this.direct_seen)
    const macs = this.open_sockets('mac')
    const state = mac_state_said(macs.map((ws) => ws.deserializeAttachment()))
    if (macs.length > 0 && state === null) {
      for (const ws of macs) close_safely(ws, 1012, 'Handshake server updated.')
    }
    const owners = new Map<number, WebSocket>()
    const partial = new Set<number>()
    for (const ws of this.ctx.getWebSockets()) {
      if (this.ctx.getTags(ws).includes('mac')) continue
      const kept = ws.deserializeAttachment() as { id?: number; partial?: boolean } | null
      const id = kept?.id
      if (typeof id !== 'number') continue
      const held = owners.get(id)
      const takes = held === undefined ||
        (held.readyState !== WebSocket.OPEN && ws.readyState === WebSocket.OPEN)
      if (!takes) continue
      owners.set(id, ws)
      if (kept?.partial === false) partial.delete(id)
      else partial.add(id)
    }
    this.core = core
    for (const [id, ws] of owners) {
      const token = ++this.token_seq
      this.socket_token.set(ws, token)
      this.live_token.set(id, token)
    }
    this.act(core.restore([...owners.keys()], state !== null, state, [...partial]))
    return core
  }

  fetch(request: Request): Promise<Response> {
    const origin = request.headers.get('x-relay-origin')
    if (origin === null) return Promise.resolve(refusal(nothing_here))
    const url = new URL(request.url)

    if (url.hostname === 'handshake.internal' && url.pathname === '/mac') {
      return this.mac_request(origin)
    }

    if (this.core === null) return Promise.resolve(refusal(nothing_here))
    const core = this.core
    if (this.direct_seen && !this.direct_kept) {
      return this.direct_save().then(() => this.visitor_came(request, url, core))
    }
    return this.visitor_came(request, url, core)
  }

  private async mac_request(origin: string): Promise<Response> {
    if (this.core === null || this.origin !== origin) {
      if (this.core !== null) this.act(this.core.mac_closed())
      this.core = null
      this.origin = origin
      await this.ctx.storage.put('origin', origin)
    }
    const response = this.mac_came(this.core_make(origin))
    await this.direct_save()
    return response
  }

  private visitor_came(request: Request, url: URL, core: HandshakeCore): Promise<Response> {
    const websocket = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
    const visit = {
      method: request.method,
      path: url.pathname + url.search,
      headers: headers_crossing(request.headers),
      websocket,
      body: request.method !== 'GET' && request.method !== 'HEAD',
      ip: request.headers.get('x-relay-ip') ?? 'unknown',
      origin: request.headers.get('origin'),
      navigates: navigation(request.headers),
    }
    const result = core.visit(visit)

    if ('refused' in result) return Promise.resolve(refusal(result.refused))

    if ('file' in result) return this.file_came(request, result.file, result.app)

    return websocket ? this.live_came(result.id, result.actions) : this.http_came(request, result)
  }

  private async file_came(request: Request, file: string, app: App): Promise<Response> {
    const pack = await this.pack(app)
    if (this.core?.app_running?.id !== app.id) return refusal(mac_outdated)
    const head = request.method === 'HEAD'
    return pack instanceof Response ? pack : app_file(pack, file, head)
  }

  private async pack(app: App) {
    const elapsed_ms = this.time.elapsed_ms()
    const wall_ms = this.time.now_ms()
    const pack = await app_pack(
      this.env,
      app.id,
      elapsed_ms,
      this.builds,
      wall_ms,
    ).catch(() => undefined)
    await this.budget_save()
    if (pack === undefined) return refusal({ status: 503, words: fetch_failed })
    return pack ?? refusal({ status: 503, words: build_unknown })
  }

  private async page_shown(answer: { status: number; cookie: string | null }, head: boolean) {
    if (answer.status === 403) return pair_first()
    if (answer.status !== 200) {
      return refusal(answer.status === 404 ? nothing_here : { status: 503, words: page_failed })
    }
    const app = this.core?.app_running ?? null
    if (app === null) return refusal({ status: 503, words: page_failed })
    const pack = await this.pack(app)
    const running = this.core?.app_running ?? null
    if (running === null || running.id !== app.id || running.generation !== app.generation) {
      return refusal(mac_outdated)
    }
    if (!(pack instanceof Response)) return app_page(pack, app, answer.cookie, head)
    if (answer.cookie !== null) pack.headers.append('set-cookie', answer.cookie)
    return pack
  }

  private mac_came(core: HandshakeCore): Response {
    for (const old of this.open_sockets('mac')) old.close(1012, 'Another connection came.')
    const [outside, inside] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(inside!, ['mac'])
    this.act(core.mac_open())
    return new Response(null, { status: 101, webSocket: outside })
  }

  private http_came(request: Request, admitted: { id: number; actions: HandshakeAction[] }) {
    const id = admitted.id
    this.drop_pending(id)
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const answer = new Promise<Answer>((answered) => {
      this.pending.set(id, {
        reply: { phase: 'pending', answered },
        writer: writable.getWriter(),
        reader: request.body?.getReader() ?? null,
        leftover: null,
      })
    })
    this.act(admitted.actions)
    return eager_promise(answer.then((head) => {
      if (head === null) return refusal({ status: 503, words: 'The computer could not answer.' })
      if ('page' in head) return this.page_shown(head.page, request.method === 'HEAD')
      try {
        const headers = new Headers(head.headers)
        for (const [name, value] of Object.entries(handshake_headers)) headers.set(name, value)
        if (!request.headers.has('sec-fetch-dest')) headers.set('content-disposition', 'attachment')
        const encoded = headers.has('content-encoding')
        const nothing = head.status === 204 || head.status === 205 || head.status === 304
        const empty = nothing || request.method === 'HEAD'
        const manual = encoded ? ({ encodeBody: 'manual' } as const) : {}
        return new Response(empty ? null : readable, { status: head.status, headers, ...manual })
      } catch {
        this.drop_pending(id)
        this.act(this.core!.visitor_gone(id))
        return refusal({ status: 503, words: 'The computer could not answer.' })
      }
    }))
  }

  private async live_came(id: number, actions: HandshakeAction[]): Promise<Response> {
    const token = ++this.token_seq
    this.live_token.set(id, token)
    const accepted = new Promise<string | null | undefined>((resolve) => {
      const finish = (protocol: string | null | undefined) => {
        if (this.opening.get(id) !== finish) return
        this.opening.delete(id)
        this.time.timeout_clear(deadline)
        resolve(protocol)
      }
      const deadline = this.time.timeout_set(() => finish(undefined), accept_wait_ms)
      this.opening.set(id, finish)
    })
    this.act(actions)
    const protocol = await accepted

    if (this.live_token.get(id) !== token) {
      return refusal({ status: 503, words: 'The computer did not answer.' })
    }

    if (protocol === undefined) {
      this.act(this.core!.visitor_gone(id))
      return refusal({ status: 503, words: 'The computer did not answer.' })
    }

    let headers: Headers
    try {
      headers = new Headers()
      if (protocol !== null) headers.set('sec-websocket-protocol', protocol)
    } catch {
      this.act(this.core!.visitor_gone(id))
      return refusal({ status: 503, words: 'The computer did not answer.' })
    }
    const [outside, inside] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(inside!, [`v:${id}`])
    this.socket_token.set(inside!, token)
    inside!.serializeAttachment({ id, partial: false })
    return new Response(null, { status: 101, webSocket: outside, headers })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const core = await this.core_ready()
    if (ws.readyState !== WebSocket.OPEN) return
    if (core === null) return ws.close(1011, 'The handshake server lost its place.')

    if (this.ctx.getTags(ws).includes('mac')) {
      if (message === 'ping') return
      this.act(core.from_mac(message))
      const f = frame_decode(message)
      if (!('refused' in f) && f.type === frame.ws_data) {
        this.live_keep(core, f.id, core.live_partial(f.id))
      }
      await this.direct_save()
      return
    }

    const id = (ws.deserializeAttachment() as { id?: number } | null)?.id
    if (typeof id !== 'number') return ws.close(1011, 'The handshake server lost its place.')
    if (!this.owns_live(ws, id) && (this.live_token.has(id) || this.socket_token.has(ws))) return
    const data = typeof message === 'string' ? message : new Uint8Array(message)
    this.act(core.visitor_live(id, data))
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const core = await this.core_ready()
    if (core === null) return

    if (this.ctx.getTags(ws).includes('mac')) {
      if (this.direct_seen && !this.direct_kept) await this.direct_save()
      if (this.open_sockets('mac').some((other) => other !== ws)) return
      return this.act(core.mac_closed())
    }

    const id = (ws.deserializeAttachment() as { id?: number } | null)?.id
    if (typeof id === 'number' && this.owns_live(ws, id)) {
      this.act(core.visitor_gone(id, code, reason))
    }
  }

  private live_keep(core: HandshakeCore, id: number, partial: boolean): void {
    for (const ws of this.open_sockets(`v:${id}`)) {
      if (!this.owns_live(ws, id)) continue
      const kept = ws.deserializeAttachment() as { id?: number; partial?: boolean } | null
      if (typeof kept?.id !== 'number' || kept.partial === partial) continue
      try {
        ws.serializeAttachment({ id: kept.id, partial })
      } catch {
        this.act(core.visitor_gone(id, 1011, 'The handshake server lost its place.'))
        return
      }
    }
  }

  private owns_live(ws: WebSocket, id: number): boolean {
    const token = this.socket_token.get(ws)
    return token !== undefined && token === this.live_token.get(id)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1006, '')
  }

  private async core_ready(): Promise<HandshakeCore | null> {
    if (this.core !== null) return this.core
    const origin = await this.ctx.storage.get<string>('origin')
    if (origin === undefined) return null
    const core = this.core_make(origin)
    await this.direct_save()
    return core
  }

  private async direct_save(): Promise<void> {
    if (!this.direct_seen || this.direct_kept) return
    try {
      await this.ctx.storage.put('direct', true)
      this.direct_kept = true
    } catch {}
  }

  private budget_save(): Promise<void> {
    const kept = budget_of(this.builds)
    const text = JSON.stringify(kept)
    if (text === this.budget_text) return this.budget_saving
    this.budget_saving = this.budget_saving.then(async () => {
      try {
        await this.ctx.storage.put('builds', kept)
        this.budget_text = text
      } catch {}
    })
    return this.budget_saving
  }

  private act(actions: HandshakeAction[]): void {
    for (const a of actions) this.one(a)
  }

  private one(a: HandshakeAction): void {
    const core = this.core!
    switch (a.kind) {
      case 'mac': {
        const [mac] = this.open_sockets('mac')
        if (mac === undefined) return this.act(core.mac_closed())
        mac.send(a.bytes as Uint8Array<ArrayBuffer>)
        return
      }
      case 'drop_mac':
        console.warn(`handshake: the Mac broke a rule: ${a.reason}`)
        for (const ws of this.open_sockets('mac')) ws.close(1008, a.reason.slice(0, 60))
        return
      case 'mac_keep':
        return this.mac_keep(core, a.state)
      case 'page':
        return this.page_one(a.id, { status: a.status, cookie: a.cookie })
      case 'head': {
        const p = this.pending.get(a.id)
        if (p?.reply.phase !== 'pending') return
        const { answered } = p.reply
        p.reply = { phase: 'streaming' }
        answered({ status: a.status, headers: a.headers.map(([n, v]) => [n, v]) })
        return
      }
      case 'piece':
        return this.piece(core, a.id, a.bytes)
      case 'end': {
        const p = this.pending.get(a.id)
        this.pending.delete(a.id)
        void p?.writer.close().catch(() => undefined)
        void p?.reader?.cancel().catch(() => undefined)
        return
      }
      case 'fail':
        return this.drop_pending(a.id)
      case 'pull':
        void this.pull(a.id)
        return
      case 'accept':
        this.opening.get(a.id)?.(a.protocol)
        return
      case 'live':
        for (const ws of this.open_sockets(`v:${a.id}`))
          ws.send(a.data as string | Uint8Array<ArrayBuffer>)
        return
      case 'shut':
        this.opening.get(a.id)?.(undefined)
        this.live_token.delete(a.id)
        for (const ws of this.open_sockets(`v:${a.id}`)) close_safely(ws, a.code, a.reason)
        return
    }
  }

  private drop_pending(id: number): void {
    const p = this.pending.get(id)
    this.pending.delete(id)
    if (p === undefined) return
    if (p.reply.phase === 'pending') p.reply.answered(null)
    void p.writer.abort().catch(() => undefined)
    void p.reader?.cancel().catch(() => undefined)
  }

  private mac_keep(core: HandshakeCore, state: MacState): void {
    this.direct_seen ||= state.app?.direct === true
    const macs = this.open_sockets('mac')
    for (const ws of macs) {
      try {
        ws.serializeAttachment(state)
      } catch {
        for (const open of macs) close_safely(open, 1012, 'Could not keep state.')
        this.act(core.mac_closed())
        return
      }
    }
  }

  private page_one(id: number, page: { status: number; cookie: string | null }): void {
    const p = this.pending.get(id)
    this.pending.delete(id)
    if (p?.reply.phase !== 'pending') return
    p.reply.answered({ page })
    void p.writer.close().catch(() => undefined)
  }

  private piece(core: HandshakeCore, id: number, bytes: Uint8Array): void {
    const p = this.pending.get(id)
    if (p?.reply.phase !== 'streaming') return
    p.writer.write(bytes).then(
      () => {
        if (this.pending.get(id) === p) this.act(core.visitor_took(id))
      },
      () => {
        if (this.pending.get(id) === p) this.gone(id)
      },
    )
  }

  private async pull(id: number): Promise<void> {
    const p = this.pending.get(id)
    if (p === undefined) return
    try {
      let bytes = p.leftover
      p.leftover = null
      while (bytes === null || bytes.length === 0) {
        const read = p.reader === null ? { done: true as const } : await p.reader.read()
        if (this.pending.get(id) !== p) return
        if (read.done) return this.act(this.core!.visitor_done(id))
        bytes = read.value
      }
      if (bytes.length > piece_bytes_max) {
        p.leftover = bytes.subarray(piece_bytes_max)
        bytes = bytes.subarray(0, piece_bytes_max)
      }
      this.act(this.core!.visitor_piece(id, bytes))
    } catch {
      if (this.pending.get(id) === p) this.gone(id)
    }
  }

  private gone(id: number): void {
    const p = this.pending.get(id)
    this.pending.delete(id)
    if (p?.reply.phase === 'pending') p.reply.answered(null)
    this.act(this.core!.visitor_gone(id))
  }
}

function eager_promise<T>(source: Promise<T>): Promise<T> {
  let done = false
  let failed = false
  let value: T | undefined
  let error: unknown
  source.then(
    (settled) => {
      value = settled
      done = true
    },
    (reason) => {
      error = reason
      failed = true
      done = true
    },
  )
  const then = <A = T, B = never>(
    onfulfilled?: ((settled: T) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> => {
    if (!done) return source.then(onfulfilled, onrejected) as Promise<A | B>
    if (failed) {
      if (onrejected === null || onrejected === undefined) return Promise.reject(error)
      try {
        return Promise.resolve(onrejected(error))
      } catch (thrown) {
        return Promise.reject(thrown)
      }
    }
    if (onfulfilled === null || onfulfilled === undefined) return Promise.resolve(value as never)
    try {
      return Promise.resolve(onfulfilled(value as T))
    } catch (thrown) {
      return Promise.reject(thrown)
    }
  }
  const caught = <B = never>(
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<T | B> => then(undefined, onrejected)
  const finally_then = (onfinally?: (() => void) | null): Promise<T> =>
    then(
      (settled) => {
        onfinally?.()
        return settled
      },
      (reason) => {
        onfinally?.()
        throw reason
      },
    )
  return { then, catch: caught, finally: finally_then } as unknown as Promise<T>
}

function close_safely(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason)
  } catch {
    ws.close(1011, '')
  }
}

const budget_entries_max = 64
const budget_clock_wall = 'wall'

function budget_of(builds: Builds): Record<string, unknown> {
  const kept: Record<string, unknown> = { clock: budget_clock_wall }
  for (const [key, value] of Object.entries(builds.counts)) {
    if (key === 'loading') continue
    kept[key] = Array.isArray(value) ? [...value] : value
  }
  return kept
}

function budget_restored(builds: Builds, kept: unknown, wall_ms: number): boolean {
  if (kept === null || typeof kept !== 'object' || Array.isArray(kept)) return false
  const counts = builds.counts as Record<string, unknown>
  const saved = kept as Record<string, unknown>
  const wall = saved.clock === budget_clock_wall
  let migrated = false
  for (const key of Object.keys(counts)) {
    if (key === 'loading') continue
    const value = saved[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      counts[key] = value
    } else if (
      Array.isArray(value) &&
      value.length <= budget_entries_max &&
      value.every((one) => typeof one === 'number' && Number.isFinite(one) && one >= 0)
    ) {
      counts[key] = key === 'fetches' && !wall ? value.map(() => wall_ms) : [...value]
      migrated ||= key === 'fetches' && !wall && value.length > 0
    }
  }
  return migrated
}

function refusal(r: Refusal): Response {
  return new Response(`${r.words}\n`, {
    status: r.status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

const page_failed = 'The computer could not open this page.'
const fetch_failed = 'The handshake server could not fetch the app. Try again in a moment.'

function navigation(headers: Headers): boolean {
  const mode = headers.get('sec-fetch-mode')
  const dest = headers.get('sec-fetch-dest')
  const framed = ['document', 'iframe', 'frame', 'embed', 'object', 'fencedframe']
  return mode === 'navigate' || mode === 'nested-navigate' || framed.includes(dest ?? '')
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

declare global {
  interface DurableObjectNamespace {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(input: RequestInfo, init?: RequestInit): Promise<Response> }
  }
  interface DurableObjectState {
    storage: {
      get<T>(key: string): Promise<T | undefined>
      put(key: string, value: unknown): Promise<void>
      delete?(key: string): Promise<void>
    }
    blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T>
    acceptWebSocket(ws: WebSocket, tags?: string[]): void
    getWebSockets(tag?: string): WebSocket[]
    getTags(ws: WebSocket): string[]
    setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void
  }
  interface WebSocket {
    serializeAttachment(value: unknown): void
    deserializeAttachment(): unknown
  }
  interface ResponseInit {
    webSocket?: WebSocket
    encodeBody?: 'automatic' | 'manual'
  }
  var WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } }
  var WebSocketRequestResponsePair: {
    new (request: string, response: string): WebSocketRequestResponsePair
  }
  type WebSocketRequestResponsePair = { readonly request: string; readonly response: string }
}
