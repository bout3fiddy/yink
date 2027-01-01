import { record_plain } from '../shared/ink_points'
import { feature_of_route } from '../shared/features'
import { license_bind, license_end_ms, license_ours, license_valid } from './canvas_license'
import fs from 'node:fs'
import path from 'node:path'
import { page_native } from '../shared/app_pack'
import { file_type } from '../runtime/runtime'
import { serve, type Server, type ServerSocket } from '../runtime/serve'
import type { WebSocketMinimal } from '@tldraw/sync-core'
import { opening_parts } from './opening_parts'
import { resume_opening } from './sync_resume'
import { sync_gzip } from './sync_gzip'
import { assert, AssertionError } from '../shared/assert'
import {
  board_default_id,
  board_draw_path,
  board_id_pattern,
  board_page_parse,
} from '../shared/board_session'
import type { SketchBounds } from '../shared/canvas_types'
import {
  document_hash_pattern,
  header_document_hash,
  image_size_bytes_max,
  path_draw,
  path_drawing_json,
  path_drawing_png,
  path_stage_preview,
  preview_size_bytes_max,
  image_edge_pixels_max,
  path_pairing,
  path_sessions,
  path_sessions_rename,
  path_sessions_delete,
  path_status,
  path_sync,
  roles,
  sync_message_size_bytes_max,
  type Role,
} from '../shared/constants'
import { generation_header, generation_valid } from '../shared/generation'
import type { Time } from '../shared/time'
import { owner_pattern } from '../shared/whiteboard'
import { png_measure } from './board_pictures'
import { png_size } from '../shared/png'
import { bounds_valid, type Board, type ImageResult } from './board'
import type { BoardRegistry } from './board_registry'
import {
  admission_revoked,
  body_admit,
  body_discard,
  body_feature,
  body_grant,
  body_revoked,
  json_error,
  lookup_error,
  preview_put,
} from './http_body'
import { page_shots_route } from './http_page_shots'
import { path_page_shots } from '../shared/page_shots'
import { authorized } from './whiteboard_keys'
import { device_paths, devices_settings_route } from './http_devices'
import {
  device_code_mint,
  device_code_route,
  device_socket_id,
  device_cookie_route,
  device_forget_route,
  device_named,
  device_pair_code,
  device_pair_route,
  device_grant,
  devices_end,
  device_paired,
  person_here,
} from './http_agents'
import {
  device_cookie_header,
  device_token,
  gate_path,
  origin_ours,
  page_guard_headers,
  pair_page,
  relay_request,
  request_secure,
  request_writes,
} from './http_gate'
import { picture_get_route, picture_put_route } from './http_picture'
import { path_picture } from '../shared/board_picture'
import { path_pdf } from '../shared/artifact'
import { path_canvas_video } from '../shared/canvas_video'
import { canvas_video_get_route } from './http_canvas_video'
import { path_render } from '../shared/board_render'
import { render_answer_route } from './http_render'
import {
  json_no_store,
  session_create_route,
  session_delete_route,
  session_rename_route,
  sessions_list_response,
} from './http_sessions'
import { path_latest } from '../shared/board_latest'
import { latest_route } from './http_latest'
import { news_get } from './http_news'
import { project_paths, projects_route } from './http_projects'
import { sketch_path } from '../shared/living_sketch'
import { sketches_route } from './http_sketches'
import {
  feature_closed,
  feature_off_response,
  feature_refusal,
  features_path,
  features_route,
} from './http_features'
import { follow_route } from './http_follow'
import { path_follow } from '../shared/follow_state'
import {
  guest_route_allowed,
  path_multiplayer,
  type GuestStamp,
} from '../shared/multiplayer'
import {
  guest_board_from_request,
  guest_credential_present,
  guest_from_request,
  guest_grant,
  guest_lease_holds,
  guest_socket_track,
  guests_store,
} from './http_guest_gate'
import { multiplayer_route } from './http_multiplayer'
import { auto_send_path, auto_send_route } from './http_auto_send'
import { agent_header_claimed, bound_agent, todos_route } from './http_todos'
import { starts_route } from './http_starts'
import { workflows_route } from './http_workflows'
import { path_workflows } from '../shared/workflows'
import { path_starts } from '../shared/starts'
import { path_todos } from '../shared/todos'
import { gifs_path } from '../shared/gifs'
import { gifs_paths, gifs_route } from './http_gifs'
import {
  path_board_prompt,
  path_settings,
  settings_home,
  settings_paths,
  settings_route,
} from './http_settings'
import { voice_report_route } from './http_voice_report'
import { voice_report_path } from '../shared/chat_voice'
import { telemetry_route } from './http_telemetry'
import { telemetry_path } from '../shared/telemetry'
import { feed_route, is_feed_path } from './http_feeds'
import type { SqliteFeedStore } from './sqlite_feed'
import { directory_trusted, file_bytes_read, file_open_owned, StorageError } from './storage'
import type { TelemetryStore } from './telemetry_store'
import { voice_keep_current, voice_keep_install, type VoiceKeep } from './voice_keep'
import { update_path, update_route } from './http_update'
import { header_board_stage, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import { video_bytes_max, video_route } from '../shared/chat_video'
import type { PrepareBinding } from './http_attach'
import { denied, whiteboard_route } from './http_whiteboard'
import { stream_path } from '../shared/request_stream'
import { direct_paths, direct_peers, direct_route } from './http_direct'
import { grant_end, grant_open, grant_own, grant_timer, type Grant } from './grant'
import { HttpWork } from './http_work'
import { RequestListener } from './request_listener'
import { HeldPeer, held_device_sockets_max, held_local_sockets_max } from './http_held'
import { path_held } from '../shared/held'
import { sync_gzip_param } from '../shared/sync_gzip_bounds'
import {
  pairing_board,
  pairing_device,
  pairing_option,
  pairing_secure,
  type Pairing,
} from './pairing'

export type ServerOptions = {
  readonly work?: HttpWork
  readonly registry: BoardRegistry
  readonly home_file?: import('./home_file').HomeFile
  readonly wake?: import('./board_wake').BoardWake
  readonly machine_key?: string
  readonly prepare_binding?: PrepareBinding
  readonly port: number
  readonly hostname: string
  readonly static_files: StaticFiles

  readonly pairing: Pairing
  readonly tailnet_address?: () => Promise<string | null>
  readonly secure_origin?: (port: number) => Promise<string | null>

  readonly tls?: { readonly cert: string; readonly key: string }

  readonly canvas_license?: string | null

  readonly relay_origin?: string

  readonly handshake_origin?: () => string | null

  readonly telemetry?: TelemetryStore

  readonly voice_keep?: VoiceKeep

  readonly feeds?: SqliteFeedStore

  readonly on_fatal: (error: AssertionError) => void
}

export type StaticFile = { readonly bytes: Uint8Array<ArrayBuffer>; readonly type: string }
export type StaticFiles = ReadonlyMap<string, StaticFile>

export type BoardStatus = {
  readonly app: 'tldraw-sync'
  readonly pid: number
  readonly port: number
  readonly session: string
  readonly session_name: string | null
  readonly draw_url: string
  readonly stage_url: string
  readonly pen_connected: boolean
  readonly stage_connected: boolean
  readonly shapes_count: number
  readonly document_hash: string
  readonly linked: boolean
  readonly protocol: number
  readonly agent_revision: number

  readonly pages: true
}

export type DaemonStatus = Pick<
  BoardStatus,
  'app' | 'pid' | 'port' | 'protocol' | 'draw_url' | 'stage_url' | 'stage_connected'
> & {
  readonly session: string | null
  readonly generation?: string
  readonly native_only?: true
  readonly handshake?: string
}

type DrawingData = {
  session_id: string
  role: Role
  renders: boolean
  board: string
  parts: boolean
  gzip: boolean
  front?: string
  resume?: string
  device: string | null
  guest: GuestStamp | null
  grant?: Grant
  release?: () => void
}
type SocketData = DrawingData | RequestListener | HeldPeer
type Socket = ServerSocket<SocketData>
type Route = Response | Promise<Response> | undefined

type Answer = (request: Request, server: Server<SocketData>) => Route

const drawing = (data: SocketData): data is DrawingData =>
  !(data instanceof RequestListener) && !(data instanceof HeldPeer)

const static_files_count_max = 4096

const static_bytes_max = 64 * 1024 * 1024
const session_id_pattern = /^[A-Za-z0-9_-]{1,64}$/
const guest_feature_poll_ms = 200

export const device_sockets_close = () => devices_end()
export const device_sockets_close_one = (id: string) => devices_end(id)

function guest_feature_watch(time: Time): () => void {
  assert(typeof time.timeout_set === 'function', 'the feature watch keeps time')
  const grant = grant_open({ kind: 'worker', id: 'guest-feature', time })
  const tick = () => {
    if (feature_closed(path_multiplayer, settings_home())) guests_store().end_all()
    grant_timer(grant, tick, guest_feature_poll_ms)
  }
  assert(grant_timer(grant, tick, guest_feature_poll_ms) !== null, 'the feature watch starts')
  return () => grant_end(grant)
}

function keeper_restore(installed: VoiceKeep | undefined, prior: VoiceKeep | null): void {
  if (installed && voice_keep_current() === installed) voice_keep_install(prior)
}

export async function server_start(options: ServerOptions): Promise<Server<SocketData>> {
  assert(options.static_files.has('/index.html'), 'the client has been built')
  const { registry } = options
  const guard = guard_create(options.on_fatal)
  const page = native_page(options)
  const fronted = licensed_page(options, page)
  const work = options.work ?? new HttpWork()
  const answer = answer_create(options, page, fronted, guard, work)
  const prior_keep = voice_keep_current()
  const installed_keep = options.voice_keep
  if (installed_keep) voice_keep_install(installed_keep)

  const server = await serve<SocketData>({
    port: options.port,
    hostname: options.hostname,
    ...(options.tls ? { tls: { cert: options.tls.cert, key: options.tls.key } } : {}),

    max_body_bytes: Math.max(image_size_bytes_max, video_bytes_max),
    fetch: answer,
    websocket: {
      max_message_bytes: sync_message_size_bytes_max,
      open: (socket) => guard(() => {
        if (work.closed) return socket.close(1001)
        if (socket.data instanceof RequestListener) return socket.data.open(socket)
        socket_admit(registry, socket, socket.data)
      }, () => undefined),
      message: (socket, message) =>
        guard(
          () => {
            if (work.closed) return

            if (!drawing(socket.data)) return socket.data.next(socket, message)
            socket_heard(registry, socket, socket.data, message)
          },
          () => undefined,
        ),
      close: (socket) =>
        guard(
          () => {
            if (socket.data instanceof RequestListener) return socket.data.close()

            socket.data.release?.()
            if (socket.data instanceof HeldPeer) return held_close(socket, socket.data)

            const board = registry.board_open(socket.data.board)
            board?.session_close(socket.data.session_id, socket_minimal(socket))
          },
          () => undefined,
        ),
    },
  }).catch((error: unknown) => {
    keeper_restore(installed_keep, prior_keep)
    throw error
  })
  const stop_watch = guest_feature_watch(registry.clock())
  const unlisten = registry.on_removed((id) => guests_store().end_board(id))
  const stop = server.stop.bind(server)
  server.stop = (close_active?: boolean) => {
    stop_watch()
    unlisten()
    keeper_restore(installed_keep, prior_keep)
    return stop(close_active)
  }
  return server
}

function answer_create(
  options: ServerOptions,
  page: string,
  fronted: (now_ms: number) => string,
  guard: ReturnType<typeof guard_create>,
  work: HttpWork,
): Answer {
  assert(page.length > 0, 'the page is built')
  assert(!work.closed, 'a server answers from its start')
  const dispatch = (carried: boolean): Answer => (sent, server) => guard(() => {
    const valid = URL.parse(sent.url)?.pathname.startsWith('/')
    const relay = options.relay_origin
    const request = valid && relay !== undefined ? relay_request(sent, relay) : sent
    const routed = () => !valid
      ? body_discard(sent).then(() => text(400, 'Bad request.'))
      : request_route(request, server, options, page, fronted(options.registry.now_ms()), held)
    const answered = carried ? work.held_run(routed, request) : work.run(routed, request)
    if (!(answered instanceof Promise)) return answered
    return answered.catch((error: unknown) => {
      if (error instanceof StorageError) {
        return json_error(503, 'storage_failure', error.message)
      }
      throw error
    })
  }, (error: unknown) => error instanceof StorageError
    ? json_error(503, 'storage_failure', error.message)
    : text(500, 'Internal error.'))
  const held = dispatch(true)
  return dispatch(false)
}

function socket_admit(registry: BoardRegistry, socket: Socket, page: HeldPeer | DrawingData) {
  const time = registry.clock()
  assert(!page.release, 'only a new socket needs its place')
  assert(!drawing(page) || !page.guest || !page.device, 'a socket has only one admission')
  if (page.device !== null) {
    const grant = (drawing(page) ? page.grant : undefined) ?? device_grant(page.device, time)
    const release = grant_own(grant, () => {
      if (page instanceof HeldPeer) held_close(socket, page)
      socket.close(4001, 'This device was unpaired.')
    })
    if (!release) return
    page.release = release
    if (drawing(page)) page.grant = grant
  }
  if (page instanceof HeldPeer) return held_open(socket, page)
  if (page.guest !== null) {
    const tracked = guest_socket_track(page.guest.id, socket)
    page.grant = tracked.grant
    page.release = tracked.release ?? undefined
    if (!tracked.release) return
  }
  socket_open(registry, socket, page)
}

function socket_open(registry: BoardRegistry, socket: Socket, data: DrawingData): void {
  assert(board_id_pattern.test(data.board), 'an upgraded socket names a valid board')
  const lookup = registry.board(data.board)

  if (lookup.kind !== 'board') {
    socket.close(1013, 'The board cannot be opened right now.')
    return
  }

  const minimal = socket_minimal(socket, data)
  const accepted = lookup.board.session_open(
    data.session_id, data.role, minimal, data.guest, data.grant, data.renders,
  )

  if (!accepted && !data.grant?.signal.aborted) {
    data.release?.()
    socket.close(1013, 'The board has too many connections.')
  }
}

function socket_heard(
  registry: BoardRegistry,
  socket: Socket,
  data: DrawingData,
  message: string | Buffer,
): void {
  assert(board_id_pattern.test(data.board), 'a heard socket names a valid board')
  assert(data.session_id.length > 0, 'a heard socket names its session')
  if (data.grant?.live === false) return

  const text = typeof message === 'string' ? message : message.toString('utf8')
  registry.board_open(data.board)?.session_message(data.session_id, socket_minimal(socket), text)
}

export const compress_from_chars = 16 * 1024

const sockets_minimal = new WeakMap<object, WebSocketMinimal>()

type SocketSends = {
  readonly readyState: number
  send(data: string | Uint8Array, compress?: boolean): unknown
  close(code?: number, reason?: string): void
}

type SocketAsks = Readonly<
  Pick<DrawingData, 'parts' | 'gzip' | 'front' | 'resume' | 'grant'> & { guest?: GuestStamp | null }
>
const asks_none: SocketAsks = { parts: false, gzip: false }

export function socket_minimal(socket: SocketSends, asks = asks_none): WebSocketMinimal {
  assert(typeof socket.readyState === 'number', 'the socket reports its state')
  assert(typeof socket.send === 'function', 'the socket can send')
  let minimal = sockets_minimal.get(socket)
  const { parts, gzip } = asks

  if (minimal === undefined) {
    const send = (data: string): boolean => {
      assert(data.length > 0, 'the room sends no empty message')
      const live = asks.guest
        ? guest_lease_holds(asks.guest.id, asks.grant)
        : asks.grant?.live !== false
      if (!live) return false
      const large = data.length >= compress_from_chars
      const packed = gzip && large ? sync_gzip(data) : null
      const sent = packed === null ? socket.send(data, large) : socket.send(packed, false)
      if (sent === 0) {
        socket.close(1013, 'The page does not read what it is sent.')
        return false
      }
      return true
    }
    minimal = {
      get readyState() {
        return socket.readyState
      },
      send: (data: string) => {
        const opening = parts ? opening_parts(data, asks.front) : null
        const frames = opening ?? [data]
        const messages = asks.resume ? resume_opening(frames, asks.resume) : frames
        for (const message of messages) if (!send(message)) break
      },
      close: (code?: number, reason?: string) => socket.close(code, reason),
    }
    sockets_minimal.set(socket, minimal)
  }

  return minimal
}

function guard_create(on_fatal: (error: AssertionError) => void) {
  return function guard<T>(run: () => T, recover: (error: unknown) => T): T {
    try {
      return run()
    } catch (error) {
      if (error instanceof AssertionError) on_fatal(error)

      console.error(error)
      return recover(error)
    }
  }
}

function page_code_note(url: URL, request: Request): void {
  assert(request.method === 'GET', 'only a page opened is noted')
  if (!url.searchParams.has('device')) return

  console.error(`pairing: ${device_named(request)} opened a page with a code`)
}

function licensed_page(options: ServerOptions, page: string): (now_ms: number) => string {
  const license = options.canvas_license ?? null
  assert(license === null || license_valid(license), 'only a plain key enters HTML')
  assert(page.includes('<html data-board-native="true"'), 'the page is already bound')

  if (license === null) return () => page

  const own = license_bind(page, license)
  const ours = license_bind(page, license_ours)
  assert(own.includes(license) && ours.includes(license_ours), 'each page carries its key')
  const end_ms = license_end_ms(license)
  return (now_ms) => (end_ms !== null && now_ms >= end_ms ? ours : own)
}

function native_page(options: ServerOptions): string {
  const generation = options.registry.generation

  const file = options.static_files.get('/index.html')!
  assert(file.bytes.length <= 65536, 'the built entry page is small')
  assert(
    generation === null || generation_valid(generation),
    'only a native generation enters HTML',
  )
  return page_native(new TextDecoder().decode(file.bytes), generation)
}

function stale_generation(request: Request, url: URL, generation: string | null): boolean {
  if (
    url.pathname === '/api/devices/code' ||
    url.pathname === '/api/devices/forget' ||
    url.pathname === '/api/devices/pair' ||
    url.pathname === '/api/devices/cookie' ||
    direct_paths.includes(url.pathname)
  ) return false
  const sync = url.pathname === path_sync
  const control = request.headers.has('x-board-owner')
  const writing = url.pathname.startsWith('/api/') && (request.method !== 'GET' || control)

  if (!sync && !writing && url.pathname !== path_stage_preview) return false

  const supplied = sync
    ? url.searchParams.get('generation')
    : request.headers.get(generation_header)
  return supplied !== generation
}

const request_route = (
  request: Request,
  server: Server<SocketData>,
  options: ServerOptions,
  native_html: string,
  fronted_html: string,
  held: Answer,
): Route => {
  const routed = body_oversized(request)
    ? body_refused(request, options.relay_origin ?? null)
    : route(request, server, options, native_html, fronted_html, held)

  if (routed === undefined) return routed

  return answer_admitted(request, unread_drained(request, routed))
}

function answer_admitted(
  request: Request,
  routed: Response | Promise<Response>,
): Response | Promise<Response> {
  if (routed instanceof Response) return routed

  assert(typeof routed.then === 'function', 'what is no answer yet is one that waits')
  return routed.then((answer) => {
    const denied = answer.ok ? body_revoked(request, false) : null
    assert(denied === null || !denied.ok, 'an answer held back is a refusal')
    return denied ?? answer
  })
}

function unread_drained(
  request: Request,
  routed: Response | Promise<Response>,
): Response | Promise<Response> {
  if (request.body === null) return routed

  return Promise.resolve(routed).then(async (answer) => {
    if (!request.bodyUsed) await body_discard(request)
    assert(request.bodyUsed, 'no body is left unread on its connection')
    return answer
  })
}

function route(
  request: Request,
  server: Server<SocketData>,
  options: ServerOptions,
  native_html: string,
  fronted_html: string,
  held: Answer,
): Route {
  const url = new URL(request.url)
  const pathname = url.pathname
  assert(pathname.startsWith('/'), 'a request path is absolute')
  const relay = options.relay_origin ?? null
  const local = loopback_request(url, server, request, options)
  const access = route_access(request, url, options, relay, local)

  if (access instanceof Response || access instanceof Promise) return access

  const cookie = access
  if (stale_generation(request, url, options.registry.generation)) return generation_moved(request)

  if (pathname === path_held) return held_upgrade(request, server, options, local, held)

  if (pathname === path_latest || registry_paths.includes(pathname)) {
    const routed = pathname === path_latest
      ? latest_route(request, options.registry, options.machine_key)
      : sessions_route(request, options.registry, options.machine_key)
    return routed.catch((error) => {
      if (error instanceof AssertionError) options.on_fatal(error)

      return json_error(503, 'storage_failure', 'Board operation failed. Check storage and retry.')
    })
  }

  if (pathname === '/api/devices' || pathname.startsWith('/api/devices/')) {
    return devices_route(request, url, server, options, request_secure(url, relay !== null))
  }

  if (pathname.startsWith('/api/') || pathname === path_sync) {
    return api_route(request, url, server, options)
  }

  if (request.method !== 'GET') return text(405, 'Method not allowed.')

  const page = board_page_parse(pathname) === null ? pathname : '/index.html'

  if (page === '/index.html') {
    page_code_note(url, request)
    const secure = request_secure(url, relay !== null)
    const headers = new Headers({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      ...page_guard_headers,
    })
    if (cookie !== null) headers.append('set-cookie', cookie)
    return new Response(secure ? fronted_html : native_html, { headers })
  }

  return static_response(options.static_files, page, request)
}

function settings_asker(
  request: Request,
  url: URL,
  server: Server<SocketData>,
  options: ServerOptions,
) {
  const relay = options.relay_origin !== undefined
  const local = loopback_request(url, server, request, options)
  const key = options.machine_key
  const mac = local && !relay && key !== undefined && authorized(request, key)
  const paired = body_grant(request)?.kind === 'device'
  assert(!mac || local, 'only loopback is the Mac')
  assert(!relay || !mac, 'nothing over the handshake server is the Mac')
  const who = mac ? 'this computer' : device_named(request)
  return { writer: mac || paired, unheard: local || request_secure(url, relay), who }
}

const person_paths: readonly string[] = [...settings_paths, ...gifs_paths, path_starts]

function person_route(
  request: Request,
  url: URL,
  server: Server<SocketData>,
  options: ServerOptions,
) {
  const asker = settings_asker(request, url, server, options)
  if (settings_paths.includes(url.pathname)) {
    if (
      url.pathname === path_board_prompt &&
      request.method === 'GET' &&
      url.searchParams.get('session') !== null
    ) {
      const refused = board_refused(request, options, url.searchParams.get('session')!)
      if (refused !== null) return refused
    }
    return settings_route(request, url, { ...options, ...asker })
  }

  const { registry, on_fatal, machine_key, relay_origin } = options
  const local = loopback_request(url, server, request, options)
  if (url.pathname === path_starts) {
    const relay = relay_origin !== undefined
    return starts_route(request, { registry, machine_key, on_fatal, local, relay })
  }

  assert(gifs_paths.includes(url.pathname), 'only settings, GIFs and starts come here')
  const here = machine_key !== undefined &&
    person_here(request, local, machine_key)
  const writer = asker.writer || here
  return gifs_route(request, url, { ...asker, writer, time: registry.clock(), on_fatal })
}

function api_route(
  request: Request,
  url: URL,
  server: Server<SocketData>,
  options: ServerOptions,
): Route {
  assert(url.pathname.startsWith('/api/') || url.pathname === path_sync, 'only the api is here')

  if (direct_paths.includes(url.pathname)) {
    return direct_route(request, url, options.relay_origin, server.port)
  }

  const target = url.searchParams.get('session')
  if (target !== null && !board_id_pattern.test(target)) {
    return json_error(400, 'malformed_session', 'A session id is 16 hex digits, or default.')
  }

  if (url.pathname === features_path) return features_route(request, settings_home())

  if (feature_closed(url.pathname, settings_home())) return feature_refusal(request, url.pathname)

  if (url.pathname === auto_send_path) return auto_send_route(request, options.registry.clock())
  if (url.pathname === sketch_path) return sketch_route(request, target, options)
  if (url.pathname === voice_report_path) return voice_report_route(request, console.error)
  if (url.pathname === telemetry_path) {
    const now = () => options.registry.now_ms()
    return telemetry_route(request, options.telemetry, now, (failed, recovered) => {
      const token = device_token(request, true, device_paired)
      return !!token && direct_peers().history(token, failed, recovered)
    })
  }
  if (is_feed_path(url.pathname)) {
    if (agent_header_claimed(request, options.machine_key)) {
      return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
    }
    return feed_route(request, url, options.feeds)
  }
  if (workspace_paths.includes(url.pathname)) return workspace_route(request, url, options)
  if (url.pathname.startsWith(path_multiplayer)) {
    return route_multiplayer(request, url, server, options)
  }

  if (person_paths.includes(url.pathname)) {
    return person_route(request, url, server, options)
  }

  if (url.pathname === update_path) {
    const { writer, who } = settings_asker(request, url, server, options)
    return update_route(request, writer, who)
  }

  const home = options.registry.list()[0]?.id ?? null
  const reading = request.method === 'GET' && url.pathname !== path_sync

  if (reading && target === null) {
    if (url.pathname.startsWith(whiteboard_path)) return denied(request)

    if (url.pathname === path_status && url.searchParams.get('server') === '1') {
      return daemon_status(options, server.port, home)
    }

    if (url.pathname === path_pairing) return json_no_store(options.pairing)
  }

  const id = target ?? (reading ? home : board_default_id)

  if (id === null) return json_error(404, 'no_boards', 'Create a board to get started.')

  return board_route(request, url, id, server, options)
}

const workspace_paths = [path_follow, path_todos, path_workflows]

async function workspace_route(request: Request, url: URL, options: ServerOptions) {
  const { registry, machine_key } = options
  assert(workspace_paths.includes(url.pathname), 'a workspace route')
  try {
    if (url.pathname === path_follow) {
      return await follow_route(request, url, registry, undefined, machine_key)
    }
    if (url.pathname === path_workflows) {
      return await workflows_route(request, url, { registry, machine_key })
    }
    return await todos_route(request, url, { registry, machine_key })
  } catch (error) {
    if (error instanceof AssertionError) options.on_fatal(error)
    const message = request.method === 'GET' ? 'Cannot read workspace storage.'
      : url.pathname === path_todos ? 'Save unconfirmed. Check the list before trying again.'
      : 'Save unconfirmed. Check the board before trying again.'
    return json_error(503, 'storage_failure', message)
  }
}

function local_writer(request: Request, url: URL): boolean {
  assert(request_writes(request), 'only a write is asked where it came from')
  const named = request.headers.has('origin')
  const ours = named && origin_ours(request, url, null)
  assert(!ours || named, 'only a page that names itself is ours')
  return !named || ours
}

function daemon_status(options: ServerOptions, port: number | undefined, home: string | null) {
  assert(port !== undefined && port > 0, 'discovery names the listening port')
  const room = home === null ? null : options.registry.board_open(home)
  assert(room === null || room.session === home, 'only the home stage is advertised')
  const handshake = options.handshake_origin?.() ?? null
  const status: DaemonStatus = {
    app: 'tldraw-sync',
    pid: process.pid,
    port,
    protocol: whiteboard_protocol,
    session: home,
    native_only: true,
    ...(options.registry.generation ? { generation: options.registry.generation } : {}),
    draw_url: options.pairing.url,
    stage_url: `http://localhost:${port}`,
    stage_connected: (room?.sessions_count('stage') ?? 0) > 0,
    ...(handshake === null ? {} : { door: handshake }),
  }
  return json_no_store(status)
}

const registry_paths: readonly string[] = [
  path_sessions,
  path_sessions_rename,
  path_sessions_delete,
  ...project_paths,
]

async function sessions_route(
  request: Request,
  registry: BoardRegistry,
  machine_key?: string,
): Promise<Response> {
  const pathname = new URL(request.url).pathname
  assert(registry_paths.includes(pathname), 'only registry routes are routed here')

  if (project_paths.includes(pathname)) return projects_route(request, registry, machine_key)

  if (pathname === path_sessions_delete && request.method === 'POST') {
    return session_delete_route(request, registry)
  }

  if (request.method === 'POST') {
    if (pathname === path_sessions) return session_create_route(request, registry, machine_key)

    return session_rename_route(request, registry, machine_key)
  }

  if (request.method !== 'GET' || pathname !== path_sessions) {
    return text(405, 'Use GET to list boards, and POST to change one.')
  }

  return news_get(request, registry.news, () => sessions_list_response(registry))
}

function sketch_route(request: Request, target: string | null, options: ServerOptions) {
  if (!target) return json_error(400, 'missing_board', 'Choose a board.')
  const refused = board_refused(request, options, target)
  if (refused !== null) return refused
  return sketches_route(request, options.registry, target).catch((error) => {
    if (error instanceof AssertionError) options.on_fatal(error)
    return json_error(503, 'storage_failure', 'Check the board before trying again.')
  })
}

const board_storage_error = (method: string) =>
  json_error(
    503,
    'storage_failure',
    method === 'GET'
      ? 'Board operation failed. Check storage and retry.'
      : 'Save unconfirmed. Check the board before trying again.',
  )

function board_whiteboard_route(
  request: Request, registry: BoardRegistry, id: string, local: boolean, options: ServerOptions,
): Promise<Response> {
  const { machine_key: key, prepare_binding, wake } = options
  const result = whiteboard_route(request, registry, id, key, local, prepare_binding, wake)
  return result.catch((error) => {
    if (error instanceof AssertionError) options.on_fatal(error)

    return board_storage_error(request.method)
  })
}

function board_refused(
  request: Request,
  options: ServerOptions,
  session: string,
): Response | null {
  if (!agent_header_claimed(request, options.machine_key)) return null
  if (bound_agent(request, options.registry)?.board === session) return null

  return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
}

function owner_wide_claim(
  request: Request,
  url: URL,
  options: ServerOptions,
): Response | null {
  if (!agent_header_claimed(request, options.machine_key)) return null
  if (url.pathname.startsWith(whiteboard_path)) return null
  if (
    !registry_paths.includes(url.pathname) &&
    url.pathname !== path_pairing &&
    url.pathname !== telemetry_path &&
    url.pathname !== path_settings
  ) return null

  return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
}

function board_route(
  request: Request,
  url: URL,
  id: string,
  server: Server<SocketData>,
  options: ServerOptions,
): Route {
  const { registry } = options
  const method = request.method
  const pathname = url.pathname
  assert(board_id_pattern.test(id), 'a routed board id is well formed')

  const local = loopback_request(url, server, request, options)

  if (pathname === stream_path) {
    const data = RequestListener.admit(request, registry, options.machine_key, local)

    if (!data) return text(403, 'Not authorized.')

    return server.upgrade(request, { data }) ? undefined : text(400, 'Expected WebSocket.')
  }

  if (pathname.startsWith(whiteboard_path)) {
    return board_whiteboard_route(request, registry, id, local, options)
  }

  const refused = board_refused(request, options, id)
  if (refused !== null) return refused

  if (pathname === path_sync) return sync_upgrade(request, url, id, server, options, local)

  const claimed = agent_header_claimed(request, options.machine_key)
  const owner = () =>
    (local && (!claimed || bound_agent(request, registry) !== null)) ||
    (body_grant(request)?.kind === 'device' && !admission_revoked(request))
  if (pathname === path_drawing_png) return drawing_route(request, url, registry, id, owner)
  if (pathname === path_page_shots) {
    return page_shots_route(request, url, (run) => board_with(registry, id, run), owner)
  }
  if (kept_paths.includes(pathname)) return picture_page_route(request, url, id, options)

  if (pathname === path_render) return render_answer_route(request, url, registry, id)

  if (method !== 'GET') return text(405, 'Method not allowed.')

  if (pathname === path_pairing) {
    return board_pairing(options, id, local, request, server.port).catch((error) => {
      if (error instanceof AssertionError) options.on_fatal(error)

      return text(503, 'QR code unavailable.')
    })
  }

  return board_with(registry, id, (board) => {
    if (pathname === path_stage_preview) return stage_preview(board, request)

    if (pathname === path_drawing_json) return Response.json(board.shapes().map(record_plain))

    if (pathname === path_status) {
      const home = !url.searchParams.has('session')
      return json_no_store(status_read(options, board, server.port, home))
    }

    return text(404, 'Not found.')
  })
}

async function board_pairing(
  options: ServerOptions,
  id: string,
  loopback: boolean,
  request: Request,
  port: number | undefined,
): Promise<Response> {
  if (options.registry.find(id) === null) return lookup_error({ kind: 'not_found' })

  const page = board_draw_path(id)
  const origin = request.headers.get('origin')
  const stage = loopback && request.headers.get(header_board_stage) === 'browser-qr'

  if (!stage || (origin !== null && origin !== new URL(request.url).origin)) {
    return json_no_store(pairing_board(options.pairing, page))
  }

  const address = await options.tailnet_address?.()

  if (options.registry.find(id) === null) return lookup_error({ kind: 'not_found' })

  const host = new URL(options.pairing.url).hostname
  assert(port !== undefined && port > 0, 'a stage shows the listening port')
  const code = device_code_mint()
  const paired = (shown: Pairing) => (code === null ? shown : pairing_device(shown.url, code))
  const local = paired(pairing_option(host, port, path_draw))

  const secure = options.canvas_license
    ? (options.handshake_origin?.() ?? (await options.secure_origin?.(port)))
    : null

  if (secure) return json_no_store({ ...paired(pairing_secure(secure, path_draw)), local })

  if (!address || address === host) return json_no_store(local)

  if (options.hostname !== '0.0.0.0' && options.hostname !== address) return json_no_store(local)

  return json_no_store({ ...paired(pairing_option(address, port, path_draw)), local })
}

const generation_moved = (request: Request) =>
  body_discard(request).then(() =>
    json_error(
      412,
      'generation_changed',
      'Reload the board or refresh its host binding before writing.',
    ),
  )

function devices_route(
  request: Request,
  url: URL,
  server: Server<SocketData>,
  options: ServerOptions,
  secure: boolean,
): Route {
  assert(url.pathname.startsWith('/api/devices'), 'only device routes come here')
  const relay = options.relay_origin !== undefined

  if (request.method === 'POST' && url.pathname === '/api/devices/pair') {
    return device_pair_route(request, secure, relay)
  }

  if (request.method === 'POST' && url.pathname === '/api/devices/cookie') {
    return device_cookie_route(request, secure, relay)
  }

  const local = loopback_request(url, server, request, options)
  const key = options.machine_key
  const mac = !relay && key !== undefined && authorized(request, key)
  const posted = request.method === 'POST'
  assert(!mac || key !== undefined, 'only the machine key proves the Mac')

  if (device_paths.includes(url.pathname)) {
    return devices_settings_route(request, url.pathname, local && mac, relay)
  }

  return body_discard(request).then(() => {
    if (posted && url.pathname === '/api/devices/code') {
      return device_code_route(request, local && mac, relay)
    }
    if (posted && url.pathname === '/api/devices/forget') {
      return device_forget_route(local, mac)
    }
    return json_error(404, 'unknown_route', 'No such route.')
  })
}

function device_admit(request: Request, token: string, registry: BoardRegistry) {
  const id = device_socket_id(token)
  assert(id != null, 'a paired token names its device')
  assert(!body_grant(request), 'a request has a single device')
  body_admit(request, () => device_paired(token), device_grant(id, registry.clock()))
}

function gate(
  request: Request,
  url: URL,
  options: ServerOptions,
  relay: string | null,
  paired: string | null,
): Response | Promise<Response> | string | null {
  const kind = gate_path(url.pathname)
  const one = relay === options.relay_origin || (relay === null && !options.relay_origin)
  assert(one, 'one handshake server')
  assert(kind === 'open' || kind === 'page' || kind === 'closed', 'every path is judged')

  const agent = relay === null && agent_credential(request, url, options, false)
  const site = request.headers.get('sec-fetch-site')
  const navigates = request.headers.get('sec-fetch-mode') === 'navigate'

  if (relay !== null && (site === 'same-site' || site === 'cross-site') && !navigates) {
    return gate_refuse(
      request,
      relay,
      json_error(403, 'foreign_origin', 'Only a page of this board may read or write here.'),
    )
  }

  if (request_writes(request) && !agent && !origin_ours(request, url, relay)) {
    return gate_refuse(
      request,
      relay,
      json_error(403, 'foreign_origin', 'Only a page of this board may write to it.'),
    )
  }

  if (kind === 'open' || agent) return null

  if (paired !== null) {
    device_admit(request, paired, options.registry)
    return null
  }

  if (relay === null && !feature_closed(path_multiplayer, settings_home()) &&
    guest_knock_allowed(request, url)) {
    return null
  }

  if (kind === 'page' && request.method === 'GET') {
    const code = url.searchParams.get('device')

    if (code === null || !/^[0-9a-f]{32}$/.test(code)) return pair_page(false)

    const token = device_pair_code(code, request)

    if (token === null) return pair_page(true)

    return device_cookie_header(token, request_secure(url, relay !== null))
  }

  return gate_refuse(
    request,
    relay,
    json_error(403, 'unpaired', 'Pair this device first: scan the code on your computer.'),
  )
}

function gate_refuse(
  request: Request,
  relay: string | null,
  response: Response,
  drain_bytes_max = image_size_bytes_max,
): Promise<Response> {
  assert(response.status >= 400 && response.status < 500, 'a gate refusal is a 4xx')
  assert(relay === null || relay.startsWith('http'), 'a relay names an origin')
  const drop = relay === null
    ? body_discard(request, drain_bytes_max)
    : request.body?.cancel().catch(() => {})
  return Promise.resolve(drop).then(() => response)
}

function agent_credential(
  request: Request, url: URL, options: ServerOptions, local: boolean,
): boolean {
  assert(options.relay_origin === undefined, 'no agent comes in by the handshake server')
  assert(url.pathname.startsWith('/'), 'a request path is absolute')
  const key = options.machine_key
  const session = url.searchParams.get('session') ?? ''
  const owner = request.headers.get('x-board-owner') ?? ''

  if (key === undefined || (!local && !url.pathname.startsWith(whiteboard_path))) return false

  if (!board_id_pattern.test(session) || !owner_pattern.test(owner)) return false

  const member = options.registry.member_for_owner(session, owner)
  if (!member || !authorized(request, options.registry.credential(key, session, owner))) {
    return false
  }
  body_admit(request, options.registry.agent_grant(session, member.id))
  return true
}

const proxy_headers = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'tailscale-user-login',
  'tailscale-user-name',
  'tailscale-headers-info',
]

function loopback_request(
  url: URL,
  server: Server<SocketData>,
  request: Request,
  options: ServerOptions,
): boolean {
  if (options.relay_origin !== undefined) return false

  assert(url.protocol === 'http:' || url.protocol === 'https:', 'a request is web')
  const host = url.hostname.replace(/\.+$/u, '')
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return false

  if (proxy_headers.some((name) => request.headers.has(name))) return false

  const address = server.requestIP(request)?.address ?? ''
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)
  assert(!local || address.length > 0, 'loopback is a real address')
  return local
}

function held_upgrade(
  request: Request,
  server: Server<SocketData>,
  options: ServerOptions,
  local: boolean,
  answer: Answer,
): Route {
  assert(new URL(request.url).pathname === path_held, 'only a held connection comes here')

  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return text(400, 'Expected a WebSocket connection.')
  }

  if (options.relay_origin !== undefined) return text(404, 'Ask plainly here.')

  const grant = body_grant(request)
  const device = grant?.kind === 'device' ? grant.id : null

  if (!local && device === null) return text(403, 'Not authorized.')

  const by = server_held(server, server.requestIP(request)?.address || null)
  const asked = async (question: Request) => {
    const answered = await answer(question, by)
    assert(answered !== undefined, 'a held question is answered, never upgraded')
    return answered
  }
  const peer = new HeldPeer(request, asked, options.on_fatal, device)
  assert(peer.asked === 0, 'a connection starts with no question')
  return server.upgrade(request, { data: peer }) ? undefined : text(400, 'Expected WebSocket.')
}

const held_kept = new Map<string, Set<Socket>>()
const held_holder = (peer: HeldPeer) => peer.device ?? 'this computer'

function held_admit(socket: Socket, peer: HeldPeer): 'full' | 'reserved' {
  const holder = held_holder(peer)
  const kept = held_kept.get(holder) ?? new Set<Socket>()
  const most = peer.device === null ? held_local_sockets_max : held_device_sockets_max
  assert(kept.size <= most, 'each keeps a bounded number of held connections')

  if (kept.size >= most) return 'full'
  assert(!kept.has(socket), 'an opening socket takes one place')
  kept.add(socket)
  held_kept.set(holder, kept)
  return 'reserved'
}

function held_open(socket: Socket, peer: HeldPeer): void {
  if (held_admit(socket, peer) === 'reserved') return peer.open(socket)

  peer.release?.()
  peer.close()
  return socket.close(1013, 'As many held connections as may be kept are open.')
}

function held_close(socket: Socket, peer: HeldPeer): void {
  const kept = held_kept.get(held_holder(peer))
  kept?.delete(socket)
  if (kept?.size === 0) held_kept.delete(held_holder(peer))
  peer.close()
  assert(!held_kept.get(held_holder(peer))?.has(socket), 'a closed connection is not kept')
}

function server_held(server: Server<SocketData>, address: string | null): Server<SocketData> {
  assert(address === null || address.length > 0, 'an address is named, or not known')
  const port = server.port
  assert(Number.isInteger(port), 'the server listens on a port')
  return {
    port,
    hostname: server.hostname,
    upgrade: () => false,
    requestIP: () => (address === null ? null : { address }),
    stop: (close_active) => server.stop(close_active),
  }
}

function board_with(
  registry: BoardRegistry,
  id: string,
  run: (board: Board) => Response | Promise<Response>,
): Response | Promise<Response> {
  const lookup = registry.board(id)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === id, 'the route runs on the board it named')
  return run(lookup.board)
}

function sync_upgrade(
  request: Request,
  url: URL,
  board: string,
  server: Server<SocketData>,
  options: ServerOptions,
  local: boolean,
): Response | undefined {
  assert(board_id_pattern.test(board), 'a sync connection names a valid board')
  const { registry } = options
  const admission = body_grant(request)
  const guest = admission?.kind === 'guest' ? guests_store().session(admission.id) : null
  const device = admission?.kind === 'device' ? admission.id : null
  if (admission?.kind === 'guest' && (!guest || guest.board !== board)) {
    return text(403, 'Not authorized.')
  }
  if (!local && device === null && guest === null) return text(403, 'Not authorized.')
  const role = roles.find((candidate) => candidate === url.searchParams.get('role'))
  const session_id = url.searchParams.get('sessionId') ?? ''

  if (role === undefined) return text(400, 'Unknown role.')
  if (guest !== null && role !== 'draw') return text(403, 'Guests may only join the draw view.')

  if (!session_id_pattern.test(session_id)) return text(400, 'Malformed session id.')

  if (registry.find(board) === null) return text(404, 'No board has that session id.')

  assert(session_id.length > 0, 'a session id that matched is not empty')
  assert(roles.includes(role), 'role is known')

  const parts = role === 'draw' && url.searchParams.get('parts') === '1'
  const gzip = url.searchParams.get(sync_gzip_param) === '1'
  const stamp = guest === null ? null : { id: guest.id, name: guest.name }
  const front = guest === null ? url.searchParams.get('front') : null
  const resume = parts && device !== null && gzip ? url.searchParams.get('resume') : null
  const data: DrawingData = {
    ...(resume && /^(new|[a-f0-9]{64})$/.test(resume) && { resume }),
    session_id, role, board, parts, gzip, device, guest: stamp,
    renders: role === 'stage' || (local && !guest && url.searchParams.get('render') === '1'),
    ...(admission && { grant: admission }),
    ...(parts && front && front.length <= 133 && { front }),
  }
  const upgraded = server.upgrade(request, { data })
  return upgraded ? undefined : text(400, 'Expected a WebSocket connection.')
}

function status_read(
  options: ServerOptions,
  board: Board,
  port: number | undefined,
  home: boolean,
): BoardStatus {
  assert(port !== undefined, 'a listening server has a port')
  assert(port > 0, 'the port is known once listening')
  const id = board.session
  const state = board.document_state()
  const stage_path = home ? '' : board_draw_path(id)
  return {
    app: 'tldraw-sync',
    pid: process.pid,
    port,
    session: id,
    session_name: options.registry.find(id)?.name ?? null,
    draw_url: home ? options.pairing.url : pairing_board(options.pairing, board_draw_path(id)).url,
    stage_url: `http://localhost:${port}${stage_path}`,
    pen_connected: board.sessions_count('draw') > 0,
    stage_connected: board.sessions_count('stage') > 0,
    shapes_count: state.shapes_count,
    document_hash: state.hash,
    linked: options.registry.members(id).length !== 0,
    protocol: whiteboard_protocol,
    agent_revision: board.native.revision,
    pages: true,
  }
}

const kept_paths = [path_picture, path_canvas_video, path_pdf]

function picture_page_route(request: Request, url: URL, id: string, options: ServerOptions) {
  const { registry } = options
  const video = url.pathname === path_canvas_video || url.pathname === path_pdf
  assert(video || url.pathname === path_picture, 'only pictures and videos are routed here')
  assert(board_id_pattern.test(id), 'a routed board id is well formed')

  if (video && request.method !== 'GET') {
    return text(405, 'Use GET to fetch a video the canvas shows.')
  }

  if (video) return board_with(registry, id, (board) => canvas_video_get_route(board, request, url))

  if (request.method === 'GET') {
    return board_with(registry, id, (board) => picture_get_route(board, url, request))
  }

  if (request.method !== 'POST') return text(405, 'Use GET to fetch a picture, POST to keep one.')

  return picture_put_route(request, registry, id).catch((error) => {
    if (error instanceof AssertionError) options.on_fatal(error)

    return json_error(503, 'storage_failure', 'The picture was not kept. Check storage.')
  })
}

function stage_preview(board: Board, request: Request): Response {
  const image = board.image_current()
  const headers = new Headers({ 'cache-control': 'no-store' })

  if (image.kind === 'image') {
    assert(image.document_hash === board.document_state().hash, 'preview matches the room')
    assert(image.bytes.byteLength <= image_size_bytes_max, 'stored image is bounded')
    const size = png_size(image.bytes)

    if (size && size.width_px <= image_edge_pixels_max && size.height_px <= image_edge_pixels_max) {
      const tag = `W/"${image.document_hash}"`
      headers.set(header_document_hash, image.document_hash)
      headers.set('etag', tag)

      if (request.headers.get('if-none-match') === tag) {
        return new Response(null, { status: 304, headers })
      }

      if (image.bytes.length <= preview_size_bytes_max) {
        return new Response(image.bytes as Uint8Array<ArrayBuffer>, {
          headers: { ...Object.fromEntries(headers), 'content-type': 'image/png' },
        })
      }
    }
  }

  return new Response(null, { status: 204, headers })
}

function image_response(result: ImageResult): Response {
  if (result.kind === 'image') {
    assert(result.bytes.byteLength > 0, 'an image is never empty')
    assert(document_hash_pattern.test(result.document_hash), 'an image names its document')
    return new Response(result.bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'content-type': 'image/png',
        'cache-control': 'no-store',
        [header_document_hash]: result.document_hash,
      },
    })
  }

  if (result.kind === 'empty') return text(404, 'The board is empty. Nothing has been drawn.')

  if (result.reason === 'stage_absent') {
    return text(
      503,
      'The drawing has changed and the presentation page is not open to ' +
        'render it. Open the board address in a browser on the computer, then fetch again.',
    )
  }

  return text(503, 'The drawing is still being rendered. Fetch again in a moment.')
}

function drawing_route(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  id: string,
  owner: () => boolean,
): Response | Promise<Response> {
  if (request.method === 'GET') {
    return board_with(registry, id, async (board) => {
      assert(document_hash_pattern.test(board.document_state().hash), 'a board has a hash')
      const image = await board.image_get(body_grant(request))
      return owner()
        ? image_response(image)
        : json_error(403, 'unpaired', 'Pair this device again.')
    })
  }
  if (request.method !== 'PUT') return text(405, 'Use GET to fetch the drawing.')

  const hash = url.searchParams.get('document_hash') ?? ''
  if (!document_hash_pattern.test(hash)) return text(400, 'Malformed document hash.')

  const bounds = bounds_parse(url.searchParams.get('bounds'))
  if (bounds === 'malformed') return text(400, 'Malformed bounds.')

  return preview_put(request, image_size_bytes_max, owner, (bytes) => {
    if (!png_measure(bytes, image_size_bytes_max)) return text(415, 'Image is not a PNG.')
    assert(bytes.byteLength > 0, 'a PNG has pixels')
    assert(bytes.byteLength <= image_size_bytes_max, 'image is bounded')
    return board_with(registry, id, (board) => {
      return board.image_put(hash, bytes, bounds)
        ? new Response(null, { status: 204 })
        : text(409, 'A newer drawing image is already available.')
    })
  })
}

function bounds_parse(value: string | null): SketchBounds | null | 'malformed' {
  if (value === null) return null

  const numbers = value.length <= 128 ? value.split(',').map(Number) : []
  const [x, y, w, h] = numbers
  const bounds = { x, y, w, h }

  if (numbers.length !== 4 || !bounds_valid(bounds)) return 'malformed'

  assert(Number.isFinite(bounds.x) && Number.isFinite(bounds.y), 'bounds have a position')
  assert(bounds.w >= 0 && bounds.h >= 0, 'bounds have a size')
  return bounds
}

const encodings = [
  ['br', '.br'],
  ['gzip', '.gz'],
] as const

function static_encoded(static_files: StaticFiles, pathname: string, request: Request) {
  const accepted = (request.headers.get('accept-encoding') ?? '').toLowerCase()
  const weights = new Map<string, number>()

  for (const part of accepted.split(',')) {
    const [name = '', ...parameters] = part.split(';').map((piece) => piece.trim())
    let weight = 1
    for (const parameter of parameters) {
      const [key, value] = parameter.split('=').map((piece) => piece.trim())
      if (key !== 'q') continue
      const parsed = Number(value)
      weight = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0
    }
    if (name === 'br' || name === 'gzip') {
      weights.set(name, Math.max(weights.get(name) ?? 0, weight))
    }
  }
  assert(pathname.startsWith('/'), 'a served path is absolute')

  const offered = encodings
    .map(([encoding, suffix], order) => ({
      encoding, suffix, order, weight: weights.get(encoding) ?? 0,
    }))
    .filter(({ weight }) => weight > 0)
    .sort((a, b) => b.weight - a.weight || a.order - b.order)

  for (const { encoding, suffix } of offered) {
    const file = static_files.get(pathname + suffix)
    if (file !== undefined) return { encoding, file }
  }
  assert(encodings.length === 2, 'two encodings are written by the build')
  return null
}

function static_response(static_files: StaticFiles, pathname: string, request: Request) {
  const file = static_files.get(pathname)

  if (file === undefined) return text(404, 'Not found.')

  assert(pathname.startsWith('/'), 'a served path is absolute')
  assert(file.type.length > 0, 'a served file has a type')
  const immutable = pathname.startsWith('/assets/')
  const cache = immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
  const encoded = static_encoded(static_files, pathname, request)

  const headers = { 'cache-control': cache, 'content-type': file.type, vary: 'accept-encoding' }

  if (encoded === null) return new Response(file.bytes, { headers })

  return new Response(encoded.file.bytes, {
    headers: { ...headers, 'content-encoding': encoded.encoding },
  })
}

function body_oversized(request: Request): boolean {
  const declared = Number(request.headers.get('content-length') ?? 0)
  assert(image_size_bytes_max < video_bytes_max, 'only a video is larger than an image')

  if (!(declared > image_size_bytes_max)) return false

  const path = new URL(request.url).pathname
  return path !== `${whiteboard_path}${video_route}` && path !== `${whiteboard_path}pdf`
}

function body_refused(request: Request, relay: string | null): Promise<Response> {
  const declared = Number(request.headers.get('content-length'))
  assert(declared > image_size_bytes_max, 'only an oversized body is refused here')
  const refusal = text(413, 'The request body is too large.')
  return gate_refuse(request, relay, refusal, Math.min(declared, video_bytes_max))
}

function text(status: number, message: string): Response {
  assert(status >= 400, 'text responses are errors')
  assert(status < 600, 'status is an HTTP status')
  assert(message.endsWith('.'), 'a message is a full sentence')
  return new Response(`${message}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function static_files_load(directory: string): StaticFiles {
  assert(path.isAbsolute(directory), 'static directory is an absolute path')
  const static_files = new Map<string, StaticFile>()
  const pending = [directory]
  let bytes_count = 0

  while (pending.length > 0) {
    const current = pending.pop() as string
    if (!directory_trusted(current)) {
      if (current === directory)
        throw new Error('The static directory is not an ordinary directory.')
      continue
    }

    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name)

      if (entry.isDirectory()) {
        pending.push(file)
      } else {
        const owned = file_open_owned(file, static_bytes_max - bytes_count)
        if (owned !== null) {
          try {
            const bytes = file_bytes_read(owned.descriptor, owned.size)
            bytes_count += bytes.byteLength
            const served = `/${path.relative(directory, file).split(path.sep).join('/')}`
            static_files.set(served, { bytes, type: file_type(file) })
          } finally {
            fs.closeSync(owned.descriptor)
          }
        }
      }

      assert(static_files.size <= static_files_count_max, 'static files are bounded')
      assert(pending.length <= static_files_count_max, 'static directories are bounded')
    }
  }

  assert(static_files.size > 0, 'the static directory is not empty')
  return static_files
}

const agent_denied = () => json_error(403, 'not_authorized', 'Not authorized for this board.')

function agent_bearer(request: Request, url: URL, options: ServerOptions): boolean {
  assert(request.headers.has('authorization'), 'a bearer was named')
  assert(url.pathname.startsWith(whiteboard_path), 'a bearer is checked on a whiteboard route')
  const key = options.machine_key
  const session = url.searchParams.get('session') ?? ''

  if (key === undefined || !board_id_pattern.test(session)) return false

  const owner = options.registry.owner(session)
  const members = options.registry.members(session)
  assert(
    members.every((member) => member.id !== 'initial' || owner !== null),
    'an initial member has a board owner',
  )

  return members.some((member) => {
    const bound = member.id === 'initial' ? owner : member.id
    return bound !== null && authorized(request, options.registry.credential(key, session, bound))
  })
}

function agent_claim(
  request: Request, url: URL, options: ServerOptions, mac: boolean, paired: string | null,
): Response | null {
  const whiteboard = url.pathname.startsWith(whiteboard_path)

  if (request.headers.has('x-board-owner')) {
    const admitted = agent_credential(request, url, options, true)
    if (admitted || !whiteboard) return null

    return agent_denied()
  }

  const bearer = request.headers.has('authorization')
  const staged = url.pathname === `${whiteboard_path}stage-inspect` ||
    url.pathname === `${whiteboard_path}stage-attach`

  if (!mac && bearer && whiteboard && !staged && !agent_bearer(request, url, options)) {
    return agent_denied()
  }

  if (paired !== null) device_admit(request, paired, options.registry)
  return null
}

const feature_gate = (request: Request, url: URL) => {
  body_feature(request, () => {
    const feature = feature_of_route(url.pathname)
    if (feature === null || !feature_closed(url.pathname, settings_home())) return null
    return feature_off_response(feature)
  })
}

function registry_write_refused(
  request: Request,
  url: URL,
  options: ServerOptions,
): Response | null {
  if (!request_writes(request) || !registry_paths.includes(url.pathname)) return null
  if (!agent_header_claimed(request, options.machine_key)) return null

  return bound_agent(request, options.registry) === null
    ? json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
    : json_error(403, 'person_only', 'Only the person can manage boards.')
}

function local_gif_read_answer(
  request: Request,
  url: URL,
  mac: boolean,
  paired: string | null,
): Response | null {
  const search = url.pathname === gifs_path
  const file = url.pathname === `${gifs_path}/file`
  if ((!search && !file) || mac || paired !== null || request_writes(request)) return null
  const site = request.headers.get('sec-fetch-site')
  const origin = request.headers.get('origin')
  const elsewhere = site === 'same-site' || site === 'cross-site'
  const foreign_origin = origin !== null && !origin_ours(request, url, null)
  assert(!elsewhere || !mac, 'a credentialed Mac request is judged before its browser site')
  if (!elsewhere && !foreign_origin) return null
  assert(search || file, 'a local GIF read is a search or a file')
  return search ? json_no_store({ found: [] }) : new Response(null, {
    headers: { 'cache-control': 'no-store' },
  })
}

function route_access(
  request: Request,
  url: URL,
  options: ServerOptions,
  relay: string | null,
  local: boolean,
): Response | Promise<Response> | string | null {
  assert(url.pathname.startsWith('/'), 'access checks an absolute path')
  feature_gate(request, url)
  const key = options.machine_key
  const mac = local && relay === null && key !== undefined && authorized(request, key)
  const paired = mac ? null : device_token(request, relay !== null, device_paired)
  const multiplayer = !feature_closed(path_multiplayer, settings_home())
  const knock = relay === null && multiplayer && guest_knock_allowed(request, url)
  const board = guest_board_from_request(request)
  const guest = multiplayer && !mac && paired === null && !knock
    ? guest_from_request(request, relay !== null, board)
    : null

  const refuse = (response: Response) => gate_refuse(request, relay, response)
  const foreign = () =>
    refuse(json_error(403, 'foreign_origin', 'Only a page of this board may write to it.'))

  if (guest !== null) {
    if (request_writes(request)) {
      const valid = local ? local_writer(request, url) : origin_ours(request, url, relay)
      if (!valid) return foreign()
    }
    const still = () =>
      guest_from_request(request, relay !== null, board)?.id === guest.id
    body_admit(request, still, guest_grant(guest.id))
    if (!guest_route_allowed(request.method, url, guest.board)) {
      return refuse(json_error(403, 'guest_forbidden', 'Guest access is limited to this board.'))
    }
    return null
  }

  const api = url.pathname.startsWith('/api/') || url.pathname === path_sync
  if (api && multiplayer && !mac && paired === null && !knock && guest === null) {
    const other = guest_from_request(request, relay !== null, null)
    if (other !== null) {
      return refuse(json_error(403, 'guest_forbidden', 'Guest access is limited to this board.'))
    }
  }

  const revoked_guest = !mac && paired === null &&
    guest_credential_present(request, relay !== null) &&
    !(url.pathname === features_path && request.method === 'GET') &&
    !knock_open_paths.has(url.pathname) &&
    (url.pathname.startsWith('/api/') || url.pathname === path_sync) &&
    (multiplayer || !feature_closed(url.pathname, settings_home()))
  if (revoked_guest) return refuse(json_error(401, 'guest_ended', 'Your guest session ended.'))

  if (!local) return gate(request, url, options, relay, paired)

  const gif_read = local_gif_read_answer(request, url, mac, paired)
  if (gif_read !== null) return gif_read
  if (request_writes(request) && !local_writer(request, url)) return foreign()
  const claim = agent_claim(request, url, options, mac, paired)
  if (claim !== null) return refuse(claim)
  const write_refusal = registry_write_refused(request, url, options)
  if (write_refusal !== null) return refuse(write_refusal)

  const claimed = owner_wide_claim(request, url, options)
  if (claimed !== null) return refuse(claimed)

  assert(local === true, 'loopback owner request passed origin check')
  return null
}

function route_multiplayer(
  request: Request,
  url: URL,
  server: Server<SocketData>,
  options: ServerOptions,
): Promise<Response> {
  assert(url.pathname.startsWith(path_multiplayer), 'only multiplayer paths route here')
  const relay = options.relay_origin ?? null
  const local = loopback_request(url, server, request, options)
  const grant = body_grant(request)
  const guest = grant?.kind === 'guest' ? guests_store().session(grant.id) : null
  const agent_claimed = agent_header_claimed(request, options.machine_key)
  if (agent_claimed && grant?.kind !== 'agent') {
    return Promise.resolve(
      json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
    )
  }
  const owner = grant?.kind === 'device'
    || (local && relay === null && grant === undefined && !agent_claimed)
  assert(!(owner && guest !== null), 'a request is never both owner and guest')
  return multiplayer_route(request, url, {
    registry: options.registry,
    home: settings_home(),
    home_file: options.home_file,
    owner,
    guest,
    secure: request_secure(url, relay !== null),
    pairing: options.pairing,
  })
}

const knock_open_paths = new Set([
  `${path_multiplayer}/invite-info`,
  `${path_multiplayer}/knock`,
  `${path_multiplayer}/knock/poll`,
])

function guest_knock_allowed(request: Request, url: URL): boolean {
  assert(url.pathname.startsWith('/'), 'knock check inspects an absolute path')
  if (url.pathname === features_path && request.method === 'GET') return true
  if (knock_open_paths.has(url.pathname)) return true
  if (request.method !== 'GET') return false
  const parsed = board_page_parse(url.pathname)
  const code = url.searchParams.get('guest')
  if (parsed === null || parsed.role !== 'draw' || code === null) return false
  const entry = guests_store().entry_board(code)
  assert(entry === null || entry.length > 0, 'invited board id is non-empty')
  return entry !== null && entry === parsed.id
}
