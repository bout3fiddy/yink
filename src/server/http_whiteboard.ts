// The routes of a linked board. Any page that can open the board's link, the iPad or the Mac
// stage, may send a request, read the board's chat and take back an agent revision, and
// nothing else. The host, on this machine and holding the board's own token, may poll,
// acknowledge, read a native scene and submit an edit. Every body is untrusted and bounded.

import { voice_keep_current } from './voice_keep'
import { helpers_valid } from '../shared/agent_helpers'
import { origin_own } from './http_origin'
import { project_of } from '../shared/board_project'
import { board_label } from '../shared/board_session'
import { agents_shown_max } from '../shared/addressed'
import type { BoardMember, ChatsRead } from '../shared/board_member'
import { chats_heard } from '../shared/board_news'
import { idle_verdict_route } from './http_idle'
import { membership_route } from './http_members'
import {
  crop_base64_max,
  pictures_base64_max,
  pictures_count_max,
  type CropDraft,
  type CropRef,
} from '../shared/chat_crop'
import { gif_giphy_valid, type GifGiphy } from '../shared/gif_giphy'
import { crop_decode, pictures_deliverable, pictures_level, voice_decode } from './crop_images'
import type { VoiceRef } from '../shared/chat_voice'
import { video_ref_valid, video_route as video_action, type VideoRef } from '../shared/chat_video'
import type { Selection } from '../shared/chat_selection'
import { video_put_route } from './http_video'
import { video_show_route } from './http_canvas_video'
import { canvas_video_route } from '../shared/canvas_video'
import { selection_too_large, selection_valid } from '../shared/chat_selection'
import { model_pattern } from '../shared/agent_models'
import { assert } from '../shared/assert'
import {
  asked_away_item,
  asked_item,
  chat_item,
  listening_key,
  listening_key_pattern,
  type ChatResponse,
} from '../shared/board_chat'
import { chat_wait_ms, document_hash_pattern } from '../shared/constants'
import {
  delivery_text,
  turn_valid,
  event_kind_retired,
  event_kinds,
  event_message_valid,
  event_state_terminal,
  event_states,
  owner_pattern,
  request_id_pattern,
  request_size_bytes_max,
  reply_text_valid,
  request_page_valid,
  request_text_valid,
  request_viewing_board_valid,
  retired_message,
  whiteboard_path,
  whiteboard_protocol,
  question_bytes_max,
  question_valid,
  type BoardEvent,
} from '../shared/whiteboard'
import { gifs_path } from '../shared/gifs'
import { ask_waits_on_asker, type AgentPlace } from './ask_waits'
import { wake_route } from './http_wake'
import type { BoardWake } from './board_wake'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { asks_key } from './asks_away'
import type { EventsChat } from './board_events'
import { gif_sheets } from './gif_sheets'
import { gif_words } from './gif_words'
import { feature_closed } from './http_features'
import { giphy_sheet } from './http_gifs'
import { settings_home } from './http_settings'
import {
  body_admit, body_discard, body_grant, body_read, body_revoked, json_error, lookup_error,
} from './http_body'
import { json_no_store, listener_names } from './http_sessions'
import { agent_header_claimed } from './http_todos'
import { wait_for_change } from './http_wait'
import { authorized } from './whiteboard_keys'
import { attach_route, type PrepareBinding } from './http_attach'
import { native_edit_route, native_revert_route, native_scene_route } from './http_native'
import { native_route_edit, native_route_revert, native_route_scene } from '../shared/native_scene'
import { picture_route } from '../shared/board_picture'
import { picture_put_route } from './http_picture'
import { render_route as render_action } from '../shared/board_render'
import { render_route } from './http_render'
import { early_host_route, early_page_route } from './voice_early'
import {
  agent_end_route,
  agent_models_route,
  agent_start_route,
  agents_offer,
  agent_started,
  agents_power,
  thinking_report_route,
  thinking_shown,
  gauges_report_route,
  gauges_shown,
  thinking_want_route,
  unpaired,
} from './http_agents'
import {
  take_host_actions,
  take_host_route,
  takes_handed,
  take_page_actions,
  take_page_route,
} from './http_takes'

// An answer of 16 KiB, escaped as JSON by any host, with the fields around it.
const ack_body_bytes_max = 64 * 1024

// What a host is told of a request: the fields it has always had, and `include_sketch` when
// the pad said. The board's own bookkeeping and the status line stay with the board.
export function event_public(event: BoardEvent) {
  const { id, kind, request_id, sketch_hash, created_at_ms, state, text, include_sketch } = event
  const gifs = gif_words.told(event)
  const shown = {
    id,
    kind,
    sketch_hash,
    created_at_ms,
    state,
    ...(request_id === undefined ? {} : { request_id }),
    ...(text === undefined ? {} : { text }),
    ...(event.agent_sent === true ? { agent_sent: true } : {}),
    ...(event.guest_name === undefined ? {} : { guest_name: event.guest_name }),
    ...(event.page === undefined ? {} : { page: event.page }),
    ...(event.page_name === undefined ? {} : { page_name: event.page_name }),
    ...(event.viewing_board === undefined ? {} : { viewing_board: event.viewing_board }),
    ...(event.viewing_board_name === undefined
      ? {}
      : { viewing_board_name: event.viewing_board_name }),
    ...(event.viewing_page === undefined ? {} : { viewing_page: event.viewing_page }),
    ...(event.viewing_page_name === undefined
      ? {}
      : { viewing_page_name: event.viewing_page_name }),
    ...(include_sketch === undefined ? {} : { include_sketch }),
    ...(event.claim && { claim: event.claim }),
    ...(event.crop && { crop: event.crop }),
    ...(event.crops && { crops: event.crops }),
    ...(gifs && { gifs }),
    ...(event.voice && { voice: event.voice }),
    ...(event.video && { video: event.video }),
    ...(event.selection && { selection: event.selection }),
    ...(event.asked && { asked_by: event.asked.by.label }),
    ...(event.asked?.board && { asked_from: event.asked.board }),
  }
  assert(!('message' in shown) && !('answer_seq' in shown), 'a host sees only the request')
  assert(shown.text === text, 'the words reach the host exactly')
  return shown
}

export const denied = async (request: Request) => {
  await body_discard(request)
  return json_error(403, 'not_authorized', 'Not authorized for this board.')
}
const unlinked = async (request: Request, offer: Record<string, unknown> = {}) => {
  await body_discard(request)
  return json_error(403, 'not_linked', 'No agent is linked to this board.', offer)
}
const upgrade = () =>
  json_error(409, 'upgrade_required', `Upgrade the host and use protocol ${whiteboard_protocol}.`)
const invalid = () => json_error(400, 'invalid_request', 'Check the whiteboard request fields.')

export async function whiteboard_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  key: string | undefined,
  local: boolean,
  prepare?: PrepareBinding,
  wake?: BoardWake,
): Promise<Response> {
  if (!key) return denied(request)

  const url = new URL(request.url)
  const action = url.pathname.slice(whiteboard_path.length)
  const owner = request.headers.get('x-board-owner')
  const origin = request.headers.get('origin')

  if (origin !== null && !origin_own(origin, url)) return denied(request)

  const scoped = { request, url, registry, session, key, owner, action, local }

  const visited = visitor_route(scoped)

  if (visited !== null) return visited

  if (action === 'stage-inspect' || action === 'stage-attach') {
    if (!prepare || !local || origin !== url.origin || request.method !== 'POST') {
      return denied(request)
    }

    if (url.search !== `?session=${session}`) return denied(request)

    const op = action === 'stage-inspect' ? 'inspect' : 'attach'
    return attach_route(request, registry, key, op, prepare, session)
  }

  if (!local || origin !== null) return denied(request)

  if (action === 'members' && request.method === 'POST') {
    if (!authorized(request, key) || url.search !== `?session=${session}`) return denied(request)

    return membership_route(request, registry, session, key)
  }

  if (['inspect', 'attach', 'link'].includes(action) && request.method === 'POST') {
    if (!authorized(request, key)) return denied(request)

    if (url.searchParams.has('session') || (action !== 'link' && url.search !== '')) {
      await body_discard(request)
      return invalid()
    }

    if (action === 'inspect' || action === 'attach') {
      return attach_route(request, registry, key, action, prepare)
    }

    return link_route(request, registry, key)
  }

  return host_route(scoped, wake)
}

// One picture of a request, for the member it was delivered to. `picture` counts the
// request's pictures from one; without it the first is meant, as an older host asks.
function crop_route({ registry, session, url, request }: ScopedRequest, member: string) {
  if (url.searchParams.get('session') !== session) return denied(request)

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const board = lookup.board
  assert(url.searchParams.get('session') === board.session, 'read only the addressed board')
  const place = url.searchParams.get('picture') ?? '1'

  if (!/^[1-9]\d?$/.test(place) || Number(place) > pictures_count_max) {
    return json_error(400, 'invalid_picture', `Ask for picture 1 to ${pictures_count_max}.`)
  }

  const id = url.searchParams.get('event') ?? ''
  const image = board.events.crop_image(id, member, Number(place))

  if (!image) return json_error(404, 'no_crop', 'No active delivered crop for this event.')

  assert(image.ref.session === board.session, 'pixels cannot cross board scope')
  return new Response(image.bytes, {
    headers: {
      'content-type': 'image/png',
      'cache-control': 'no-store',
      'x-crop-sha256': image.ref.sha256,
      'x-crop-count': String(image.count),
      'content-length': String(image.bytes.length),
      'x-content-type-options': 'nosniff',
    },
  })
}

// The recording of a request, as it was recorded, for the member it was delivered to.
function voice_route({ registry, session, url, request }: ScopedRequest, member: string) {
  if (url.searchParams.get('session') !== session) return denied(request)

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const audio = lookup.board.events.voice_audio(url.searchParams.get('event') ?? '', member)

  if (!audio) return json_error(404, 'no_voice', 'No active delivered recording for this event.')

  assert(audio.ref.session === lookup.board.session, 'a recording cannot cross board scope')
  assert(audio.bytes.length === audio.ref.bytes, 'the recording served is the one committed')
  return new Response(audio.bytes, {
    headers: {
      'content-type': audio.ref.type,
      'cache-control': 'no-store',
      'x-voice-sha256': audio.ref.sha256,
      'content-length': String(audio.bytes.length),
      'x-content-type-options': 'nosniff',
    },
  })
}

// What a page sends of what is said: a take's pieces, or a voice message's as it is recorded.
function page_sound({ registry, session, url, request, action }: ScopedRequest, early: boolean) {
  assert(early === (action === 'voice/early'), 'early sound is named so')
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === session, 'sound stays on its board')
  const current = () => registry.board(session)
  return early
    ? early_page_route(lookup.board, request, current)
    : take_page_route(action, lookup.board, url, request, current)
}

// The video of a request, as it was sent, for the member it was delivered to. It is read from
// the disk as it goes out, never held whole.
async function video_get_route(
  { registry, session, url, request }: ScopedRequest,
  member: string,
) {
  if (url.searchParams.get('session') !== session) return denied(request)

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const board = lookup.board
  const video = board.events.video_of(url.searchParams.get('event') ?? '', member)
  const blob = video === null ? null : await board.videos.blob(video)

  if (video === null || blob === null) {
    return json_error(404, 'no_video', 'No active delivered video for this event.')
  }

  assert(video.session === board.session, 'a video cannot cross board scope')
  assert(blob.size === video.bytes, 'the video served is the one committed')
  return new Response(blob, {
    headers: {
      'content-type': video.type,
      'cache-control': 'no-store',
      'x-video-sha256': video.sha256,
      'content-length': String(video.bytes),
      'x-content-type-options': 'nosniff',
    },
  })
}

const sound_host_actions: readonly string[] = [...take_host_actions, 'voice/hear']

// Talk while sketching, and voice messages as they are recorded, for the board's listener.
function take_hosted({ registry, session, url, request, action }: ScopedRequest) {
  const early = action === 'voice/hear'
  assert(early || take_host_actions.some((known) => known === action), 'sound is routed here')

  if (url.searchParams.get('session') !== session) return denied(request)

  if (early && request.method !== 'GET') return denied(request)

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === session, 'sound stays on its board')
  return early
    ? early_host_route(lookup.board, url, request)
    : take_host_route(action, lookup.board, url, request, () => registry.board(session))
}

function idle_get_route({ registry, session, url, request }: ScopedRequest, member: string) {
  assert(member.length > 0, 'idle check names a member')
  assert(session.length > 0, 'idle check names a board')

  if (url.search !== `?session=${session}`) return denied(request)

  return idle_verdict_route(registry, session, member)
}

// What a delivered request carries, each for the member it reached.
const carried_routes = new Map([
  ['crop', crop_route],
  ['voice', voice_route],
  [video_action, video_get_route],
  ['idle', idle_get_route],
])

// A picture handed to the board, a video it keeps to be shown, or a picture asked of its stage.
// What a host tells the board of its agent as it changes: how it thinks, how much it has left,
// and its helpers at work; and a workflow's run it was started for, which it takes.
const told_routes = new Map([
  ['thinking', thinking_hosted],
  ['gauges', gauges_hosted],
  ['helpers', helpers_hosted],
  ['run', run_hosted],
])

const posted_routes = new Map<string, typeof picture_put_route>([
  ['pdf', (req, reg, id) => video_put_route(req, reg, id, () => true, true)],
  [picture_route, picture_put_route],
  [canvas_video_route, video_show_route],
  [render_action, render_route],
])

async function host_route(scoped: ScopedRequest, wake?: BoardWake) {
  const { request, registry, session, owner, key, action, url } = scoped
  const member = registry.member_for_owner(session, owner)
  if (!owner || !member || !authorized(request, registry.credential(key, session, owner))) {
    return denied(request)
  }
  if (!body_grant(request)) body_admit(request, registry.agent_grant(session, member.id))

  const carried = carried_routes.get(action)

  if (carried && request.method === 'GET') return carried(scoped, member.id)

  if (sound_host_actions.includes(action)) return take_hosted(scoped)

  if (action === 'say') {
    if (request.method !== 'POST' || url.search !== `?session=${session}`) return denied(request)

    const author = registry.managed(session) ? member : undefined
    return say_route(request, registry, session, author)
  }

  if (action === 'ask') return ask_hosted(scoped, member)
  if (action === 'question') return question_route(scoped, member.id)
  const told = told_routes.get(action)
  if (told) return told(scoped, member.id)

  if (action === 'wake' && wake && request.method === 'POST') {
    if (url.search !== `?session=${session}` || !authorized(request, key, 'x-wake-operator')) {
      return denied(request)
    }

    return wake_route(request, registry, session, wake, member.id)
  }

  if (wake?.owns(session, member.id) && (action === 'poll' || action === 'ack')) {
    await body_discard(request)
    return json_error(409, 'wake_enabled', 'Disable daemon wake before consuming requests.')
  }

  registry.listener_seen(session)

  // A binding check proves identity without polling or opening the event journal.
  if (action === 'binding' && request.method === 'GET') {
    return json_no_store({ session, owner, protocol: whiteboard_protocol, sleep: true })
  }

  const posted = posted_routes.get(action)

  if (posted && request.method === 'POST') return posted(request, registry, session)

  if (action === native_route_edit && request.method === 'POST') {
    return native_edit_route(request, registry, session, member)
  }

  if (action === 'ack' && request.method === 'POST') {
    return ack_route(request, registry, session, () => !wake?.owns(session, member.id), member.id)
  }

  if (request.method === 'GET' && (action === 'poll' || action === native_route_scene)) {
    return host_read(scoped, member, owner)
  }

  await body_discard(request)
  return json_error(404, 'unknown_route', 'No such whiteboard operation.')
}

function host_read(
  scoped: ScopedRequest, member: BoardMember, owner: string,
): Response | Promise<Response> {
  const { action, url, request, registry, session } = scoped
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const board = lookup.board
  assert(board.session === session, 'a host never crosses a board boundary')
  assert(registry.member_for_owner(session, owner)?.id === member.id, 'read only as this member')

  if (action !== 'poll') return native_scene_route(board)

  if (registry.managed(session) && registry.listening(session, member.id)) {
    return json_error(409, 'listener_busy', 'Close this member’s listener before polling.')
  }

  const waiting = board.events.eligible(registry.managed(session) ? member.id : undefined)

  if (!pictures_deliverable(pictures_level(request.headers), waiting)) {
    return json_error(409, 'upgrade_required', 'Update the host to receive cropped images.')
  }

  return poll_route(url, board, owner, registry.managed(session) ? member : undefined)
}

type ScopedRequest = {
  request: Request
  url: URL
  registry: BoardRegistry
  session: string
  key: string
  owner: string | null
  action: string
  local?: boolean
}

// A reader may ask to be held until the chat changes. It is answered as any reader is, by the
// rules as they stand when the wait ends: a board unlinked meanwhile shows nothing.
function chat_visit({ request, url, registry, session }: ScopedRequest) {
  assert(request.method === 'GET', 'the chat is read here, never written')
  assert(url.searchParams.get('session') === session, 'a page reads its own board’s chat')
  const read = () => {
    if (registry.managed(session)) return chat_route(url, registry, session)

    if (!registry.members(session).length) return unlinked(request, agents_offer(registry, session))

    return chat_route(url, registry, session)
  }

  if (url.searchParams.get('wait') !== '1') return read()

  return chat_held(request, url, registry, session, read)
}

// What anyone who can open the board's link may do, from an iPad or the Mac stage: send a
// request, read the chat it sends to, and take back an agent revision of the drawing the page
// already edits. The page names its board in the address; no credential is asked for or
// granted. Null is any other route, for the host's credentials to decide.
function visitor_route(visit: ScopedRequest): Response | Promise<Response> | null {
  const { request, url, registry, session, action } = visit
  const crop = action === 'event/crop' || action === 'event/voice'
  const posting = request.method === 'POST'
  const notifying = posting && (crop || action === 'event/v2' || action === 'event')
  const reading = action === 'chat' && request.method === 'GET'
  const reverting = action === native_route_revert && request.method === 'POST'
  const checking = posting && action === 'event/check'
  const stopping = posting && (action === 'event/stop' || action === 'event/choose')

  const early = posting && action === 'voice/early'
  const taking = early || take_page_actions.some((known) => known === action)
  const modelling = action === 'agent/models' && request.method === 'GET'
  const agent_posts = ['agent/start', 'agent/end', 'agent/thinking']
  const agenting = modelling || (posting && agent_posts.includes(action))

  // A video is sent ahead of the message that names it, as anyone who may send one does.
  const filming = posting && action === video_action
  const visiting = notifying || reading || reverting || taking || stopping || checking || agenting

  if (!visiting && !filming) return null

  if (url.searchParams.get('session') !== session) return denied(request)

  // Starting an agent and ending one are the person's, from the Mac or a device paired with it,
  // as is asking which models each may work with.
  if (agenting) return agent_route(visit)

  // A take is the page's own: it is kept whether or not an agent is linked to hear it.
  // So is the sound of a voice message being recorded.
  if (taking) return page_sound(visit, early)

  if (reading) return chat_visit(visit)

  // A tick is the person's record of having read an answer: it is kept on a board whose agents
  // have all gone, as the chat it ticks is still read there.
  if (checking) return check_route(request, registry, session)

  if (!registry.members(session).length) return unlinked(request)

  assert(registry.find(session) !== null, 'only a listed board is visited')

  // Rechecked after each await: a board unlinked, or passed to another host meanwhile, takes
  // nothing more. A chat member arriving or leaving is neither an unlink nor a handoff.
  const term = registry.host_term(session)
  const current = () => registry.members(session).length > 0 && registry.host_term(session) === term

  if (stopping) {
    const choosing = action === 'event/choose'

    // Allowing what an agent asks to do is the person's, as starting one is: anyone who can
    // open the board may stop its work, but not let it act.
    if (choosing && !agents_power(request, visit.local === true, visit.key)) {
      return body_discard(request).then(unpaired)
    }

    const route = choosing ? choose_route : stop_route
    return route(request, registry, session, current)
  }

  if (filming) return video_put_route(request, registry, session, current)

  if (notifying && crop) return crop_submit_route(visit, current)

  if (notifying) return event_route(visit, current)

  return native_revert_route(request, registry, session, current)
}

// The requests still waiting, as a host is handed them.
function poll_route(url: URL, board: Board, owner: string, member?: BoardMember) {
  if (url.searchParams.get('protocol') !== String(whiteboard_protocol)) return upgrade()

  const session = board.session
  const events = board.events.poll(member).map((event) => ({
    ...event_public(event),
    ...(event.selection && { selected_shapes: event.selected_shapes }),
    ...takes_handed(board, event.text),
    text: delivery_text(event),
  }))
  const sketch_hash = board.document_state().hash
  const agent_revision = board.native.revision
  const protocol = whiteboard_protocol
  assert(Number.isSafeInteger(agent_revision), 'the change counter remains exact')
  assert(
    events.every((event) => !event_kind_retired(event.kind)),
    'a retired kind never wakes',
  )
  assert(
    events.every((event) => !('message' in event)),
    'a host is never handed an answer',
  )
  return json_no_store({ protocol, session, owner, sketch_hash, agent_revision, events })
}

async function link_route(request: Request, registry: BoardRegistry, key: string) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const protocol = whiteboard_protocol

  if ((body.value as { protocol?: unknown } | null)?.protocol !== protocol) return upgrade()

  const { owner, native } = (body.value ?? {}) as { owner?: unknown; native?: unknown }

  if (typeof owner !== 'string' || !owner_pattern.test(owner)) return invalid()

  if (native !== undefined && typeof native !== 'boolean') return invalid()

  const source = request.headers.get('x-binding-session')

  // A proof always names its own board. Never search other memberships to select one.
  const existing =
    source && registry.member_for_owner(source, owner)
      ? registry.find(source)
      : registry.list().find(({ id }) => registry.owner(id) === owner)

  if (existing || source !== null) {
    if (
      existing?.id !== source ||
      !existing ||
      !authorized(request, registry.credential(key, existing.id, owner), 'x-binding-proof')
    )
      return json_error(403, 'binding_required', 'Supply the current private binding as proof.')
  }

  const result = existing ? { kind: 'created' as const, session: existing } : registry.link(owner)

  if (result.kind === 'full') return json_error(409, 'sessions_full', 'Board capacity reached.')

  const session = result.session.id
  assert(registry.member_for_owner(session, owner) !== null, 'issue only after binding commit')
  registry.listener_seen(session)
  const token = registry.credential(key, session, owner)
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === session, 'link opens its own native room')
  return json_no_store({
    protocol,
    session,
    owner,
    token,
    native: true,
    ...(registry.generation ? { generation: registry.generation } : {}),
  })
}

// A Send names a replay key and carries words, a pinned selection, or both. Only legacy clients
// request a whole sketch by hash. The server, not the client, supplies any selected records.
async function event_route(visit: ScopedRequest, current: () => boolean) {
  const { request, registry, session, key } = visit
  const body = await body_read(request, request_size_bytes_max)

  if (!body.ok) return body.response

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  if (!current()) return json_error(403, 'not_linked', 'No agent is linked to this board.')

  assert(registry.members(session).length > 0, 'a Send is queued only on a linked board')
  assert(lookup.board.session === session, 'attachment lookup stays on the addressed board')
  const agent_sent = body_grant(request)?.kind === 'agent' || agent_header_claimed(request, key)
  const fields = body.value as Record<string, unknown> | null
  return event_submit(fields, lookup.board, registry, agent_sent)
}

// A request named by its id, and nothing else unless `more` names it: what the person sends to
// stop a request or tick its answer.
async function event_named(request: Request, more: readonly string[] = []) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const value = body.value as Record<string, unknown> | null

  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.keys(value).every((key) => key === 'id' || more.includes(key)) ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(value.id)
  ) {
    return invalid()
  }

  assert(Object.keys(value).length <= 1 + more.length, 'only the fields named are read')
  return value as Record<string, unknown> & { id: string }
}

// The person stops one of the board's requests that is not yet answered: see `BoardEvents.stop`.
async function stop_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
) {
  const value = await event_named(request)

  if (value instanceof Response) return value

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')

  const result = lookup.board.event_stop(value.id)
  assert(result === 'missing' || result === 'ended' || result.id === value.id, 'stops the named')

  if (result === 'missing') return json_error(404, 'unknown_event', 'No such request here.')

  if (result === 'ended') return json_error(409, 'already_ended', 'That request has ended.')

  assert(result.state === 'failed' && result.stopped === true, 'a stopped request has ended')
  registry.requests_ready(session)
  return json_no_store({ status: 'success', code: 'stopped', id: result.id })
}

// The person ticks an answer as checked, or takes the tick back: see `BoardEvents.check`.
async function check_route(request: Request, registry: BoardRegistry, session: string) {
  const value = await event_named(request, ['checked'])

  if (value instanceof Response) return value

  if (typeof value.checked !== 'boolean') return invalid()

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const result = lookup.board.event_check(value.id, value.checked)
  assert(result === 'missing' || result === 'open' || result.id === value.id, 'ticks the named')

  if (result === 'missing') return json_error(404, 'unknown_event', 'No such request here.')

  if (result === 'open') return json_error(409, 'not_ended', 'That request has not ended.')

  assert(((result.checked_at_ms ?? null) !== null) === value.checked, 'the tick is as asked')
  assert(!('state' in result) || event_state_terminal(result.state), 'only an ended ask is ticked')
  return json_no_store({ status: 'success', code: 'checked', id: result.id })
}

function agent_route({ request, registry, session, key, action, local }: ScopedRequest) {
  if (action === 'agent/models') {
    return agent_models_route(request, registry, session, !!local, key)
  }

  assert(request.method === 'POST', 'an agent is started, changed or ended by a POST')

  if (action === 'agent/thinking') {
    return thinking_want_route(request, registry, session, local === true, key)
  }

  assert(action === 'agent/start' || action === 'agent/end', 'only agent routes come here')
  return action === 'agent/start'
    ? agent_start_route(request, registry, session, local === true, key)
    : agent_end_route(request, registry, session, key, local === true)
}

// The agent holding a request asks the person something on it: see `BoardEvents.question`.
async function question_route(scoped: ScopedRequest, member: string) {
  const { request, registry, session } = scoped

  if (request.method !== 'POST') return json_error(405, 'method', 'Ask a question with POST.')

  const lane = registry.managed(session) ? member : 'initial'
  const body = await body_read(request, question_bytes_max)

  if (!body.ok) return body.response

  const { event, ...asked } = (body.value ?? {}) as Record<string, unknown>
  const shell = asked.shell === true ? { shell: true as const } : {}
  const question = { ...asked, ...shell }

  if (asked.shell === false) delete question.shell

  const unasked = question_valid(question) && question.chosen === undefined
  const board_says = question_valid(question) && question.after === undefined

  if (typeof event !== 'string' || !unasked || !board_says) return invalid()

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const result = lookup.board.events.question(event, lane, question)

  if (result === 'missing') return json_error(404, 'unknown_event', 'No such request in hand.')

  if (result === 'transition') {
    return json_error(409, 'invalid_transition', 'That request has ended.')
  }

  assert(result.question?.key === question.key, 'the request holds the question asked')
  assert(!event_state_terminal(result.state), 'a question is asked on an open request')
  return json_no_store({ status: 'success', code: 'asked', event, key: question.key })
}

// The person answers an agent's question with one of its choices: see `BoardEvents.choose`.
async function choose_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const value = (body.value ?? {}) as Record<string, unknown>
  const { id, key, choice } = value

  if (
    Object.keys(value).length !== 3 ||
    typeof id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(id) ||
    typeof key !== 'string' ||
    !Number.isSafeInteger(choice)
  ) {
    return invalid()
  }

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')

  const result = lookup.board.events.choose(id, key, choice as number)

  if (result === 'missing') return json_error(404, 'unknown_question', 'No such question here.')

  if (result === 'transition') return json_error(409, 'already_chosen', 'That was answered.')

  assert(result.question?.chosen === choice, 'the request holds the choice made')
  assert(!event_state_terminal(result.state), 'a choice is made on an open request')
  return json_no_store({ status: 'success', code: 'chosen', id, choice })
}

// One enlarged body arrives at a time across every visiting board. Legacy sends keep their
// 16 KiB cap.
type Submission = 'free' | 'reading'
let submission: Submission = 'free'

const carried_strings = ['kind', 'request_id', 'text', 'page', 'viewing_board', 'viewing_page']

function crop_fields_valid(
  fields: Record<string, unknown>,
  selection: unknown,
  spoken: boolean,
  crops: unknown,
  video: unknown,
): boolean {
  assert(typeof spoken === 'boolean', 'voice flag is a boolean')
  assert(fields !== null && typeof fields === 'object', 'carried fields are an object')

  if (fields.include_sketch !== false) return false

  if (selection !== undefined && (spoken || crops !== undefined || video !== undefined)) {
    return false
  }

  const bad = Object.entries(fields).some(
    ([k, v]) => k !== 'include_sketch' && (!carried_strings.includes(k) || typeof v !== 'string'),
  )

  if (bad) return false

  const meta = selection === undefined ? fields : { ...fields, selection }
  return Buffer.byteLength(JSON.stringify(meta)) <= request_size_bytes_max
}

async function crop_submit_route(visit: ScopedRequest, current: () => boolean) {
  const { request, registry, session } = visit
  const value = await crop_body(visit)
  if (value instanceof Response) return value

  if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')

  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid()

  const fields = value as Record<string, unknown>
  const whole = await gifs_placed(visit, fields)
  const denied = body_revoked(request)
  if (denied !== null) return denied

  if (whole === null) return json_error(409, 'gif_gone', 'Send this GIF as its picture.')

  if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')

  const read = crop_read(visit, whole)
  if (read instanceof Response) return read

  const lookup = registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  return event_submit(read.named, lookup.board, registry, read.agent_sent, read.decoded)
}

async function crop_body(visit: ScopedRequest): Promise<unknown> {
  const { request, action } = visit
  assert(action === 'event/voice' || action === 'event/crop', 'only these carry a large body')
  if (submission !== 'free') {
    await body_discard(request)
    return json_error(429, 'crop_busy', 'Another crop is arriving. Try again.')
  }

  submission = 'reading'
  try {
    // A recording may come with pictures beside it: room for all of them.
    const voice_max = action === 'event/voice' ? crop_base64_max : 0
    const carried_max = voice_max + pictures_base64_max
    const body = await body_read(request, carried_max + request_size_bytes_max + 1024)
    return body.ok ? body.value : body.response
  } finally {
    submission = 'free'
  }
}

// The message with a picture in the place of each GIF it only names (formal/GifSent.tla), or
// null when this computer does not have one of them and cannot get it, or when together they are
// more than a message carries: the pictures the page has instead are small.
async function gifs_placed(
  { request, registry, session }: ScopedRequest, value: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const { crop, crops } = value
  const rest = Array.isArray(crops) ? crops : []
  if (rest.length >= pictures_count_max) return value

  const drafts: unknown[] = []
  let named = 0
  let length = 0

  for (const one of [crop, ...rest]) {
    const { giphy, held, png } = (one ?? {}) as Record<string, unknown>
    if (png !== undefined || (giphy === undefined && held === undefined)) {
      drafts.push(one)
      length += typeof png === 'string' ? png.length : 0
      continue
    }

    if (feature_closed(gifs_path, settings_home())) return null

    const sheet = typeof held === 'string' ? await gif_sheets.held(held)
      : gif_giphy_valid(giphy ?? null)
        ? await giphy_sheet(request, giphy as GifGiphy, registry.clock()) : null
    if (sheet === null) return null

    const { width, height } = sheet
    drafts.push({ session, width, height, png: sheet.png, ...(giphy !== undefined && { giphy }) })
    length += sheet.png.length
    named += 1
  }

  if (named > 0 && length > pictures_base64_max) return null

  assert(drafts.length === 1 + rest.length, 'every picture keeps its place')
  assert(drafts.length <= pictures_count_max, 'a message carries a few pictures')
  const [first, ...more] = drafts
  return {
    ...value,
    ...(crop !== undefined && { crop: first }),
    ...(Array.isArray(crops) && { crops: more }),
  }
}

type CropRead = {
  readonly named: Record<string, unknown>
  readonly agent_sent: boolean
  readonly decoded: Carried
}

// Nothing here waits: what is decoded is this message alone, whatever else arrives.
function crop_read(visit: ScopedRequest, value: Record<string, unknown>): CropRead | Response {
  const { request, registry, session, action, key } = visit
  const { crop, crops, voice, video, selection, ...fields } = value
  const spoken = action === 'event/voice'

  if (!crop_fields_valid(fields, selection, spoken, crops, video)) return invalid()

  if (!spoken && voice !== undefined) return invalid()

  const heard = spoken ? voice_decode(voice, session) : null

  if (spoken && !heard) return json_error(400, 'invalid_voice', 'Attach a bounded recording.')

  const pictured = !spoken || crop !== undefined || crops !== undefined
  const shown = pictured ? pictures_decode(crop, crops, session) : undefined

  if (shown === null) return json_error(400, 'invalid_crop', 'Attach a valid bounded PNG crop.')

  if (shown === 'too_large') return json_error(413, 'pictures_too_large', pictures_too_large)

  const decoded = heard
    ? { ...shown, voice: heard.ref, png: heard.png, ref: shown?.ref, picture: shown?.png }
    : shown!
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  if (heard?.ref.early) lookup.board.early.forget(heard.ref.early)

  const named = {
    ...fields,
    ...(video !== undefined && { video }),
    ...(selection !== undefined && { selection }),
  }
  assert(!('crop' in named), 'pictures go beside what is said of them')
  assert(!spoken || decoded.png === heard?.png, 'a recording is carried first')
  const agent_sent = body_grant(request)?.kind === 'agent' || agent_header_claimed(request, key)
  return { named, agent_sent, decoded }
}

const video_missing = 'The computer no longer has this video. Remove it and choose it again.'

const pictures_too_large =
  'These pictures are too large to send together. Remove one, or send it in its own message.'

// Every picture of one message, each proven a bounded PNG. All of them or none: one that
// cannot be read, or too many, refuses the message, and so does more than a message may carry.
function pictures_decode(crop: unknown, crops: unknown, session: string) {
  const rest = crops === undefined ? [] : crops

  if (!Array.isArray(rest) || rest.length >= pictures_count_max) return null

  if (crops !== undefined && rest.length === 0) return null

  // Sizes first: nothing is inflated for a message that is refused for its size.
  const sizes = [crop, ...rest].map((c) => (c as { png?: unknown } | null)?.png)

  if (!sizes.every((png) => typeof png === 'string')) return null

  if (sizes.reduce((sum, png) => sum + (png as string).length, 0) > pictures_base64_max) {
    return 'too_large'
  }

  const first = crop_decode(crop, session)
  const more = rest.map((c) => crop_decode(c, session))

  if (first === null || more.some((picture) => picture === null)) return null

  assert(more.length < pictures_count_max, 'a message carries a few pictures')
  assert(more.length === rest.length, 'every picture sent was read')

  // How a GIF from Giphy was found goes with its picture to the agent.
  for (const [at, one] of [crop, ...rest].entries()) {
    const { giphy } = one as CropDraft
    if (giphy) gif_words.keep([first, ...more][at]!.ref.sha256, giphy, session)
  }

  return {
    ...first,
    ...(more.length > 0 && { crops: more.map((p) => p!.ref), more: more.map((p) => p!.png) }),
  }
}

const send_fields = new Set([
  ...carried_strings,
  'sketch_hash',
  'include_sketch',
  'selection',
  'video',
])

// What a request carries beside its words: `png` is the recording when there is one, with
// the first picture in `picture`; otherwise `png` is the first picture. `more` are the rest.
type Carried = {
  ref?: CropRef
  voice?: VoiceRef
  png: string
  picture?: string
  crops?: CropRef[]
  more?: string[]
}

function viewing_fields(
  value: Record<string, unknown> | null,
  session: string,
  registry: BoardRegistry,
) {
  assert(session.length > 0, 'viewing context belongs to a session')
  const raw_board = value?.viewing_board

  if (raw_board !== undefined && !request_viewing_board_valid(raw_board)) return invalid()

  const raw_page = value?.viewing_page

  if (raw_page !== undefined && !request_page_valid(raw_page)) return invalid()

  const viewed = raw_board !== undefined && raw_board !== session ? registry.find(raw_board) : null

  if (viewed === null) return {}

  assert(viewed.id !== session, 'viewing context only names another board')
  const viewing_page = raw_page
  const viewing_page_name =
    viewing_page !== undefined
      ? (registry.boards_open().get(viewed.id)?.page_name(viewing_page) ?? null)
      : null
  return {
    viewing_board: viewed.id,
    viewing_board_name: board_label(viewed),
    ...(viewing_page !== undefined && { viewing_page }),
    ...(viewing_page_name !== null && { viewing_page_name }),
  }
}

function event_submit(
  value: Record<string, unknown> | null,
  board: Board,
  registry: BoardRegistry,
  agent_sent: boolean,
  crop?: Carried,
) {
  const session = board.session
  const { sketch_hash: hash, include_sketch, request_id, text } = value ?? {}

  // A page from before the upgrade may still ask for an interpretation. Nothing is queued.
  if (event_kind_retired(value?.kind)) return json_error(409, 'retired', retired_message)
  const kind = event_kinds.find((k) => k === value?.kind)
  if (include_sketch !== undefined && typeof include_sketch !== 'boolean') return invalid()

  const sketch = include_sketch !== false
  const hash_valid = typeof hash === 'string' && document_hash_pattern.test(hash)
  if (!kind || (sketch ? !hash_valid : hash !== undefined)) return invalid()
  if (typeof request_id !== 'string' || !request_id_pattern.test(request_id)) return upgrade()
  if (text !== undefined && !request_text_valid(text)) {
    return json_error(400, 'invalid_text', 'Use up to 4000 Unicode characters without controls.')
  }

  const page = value?.page
  if (page !== undefined && !request_page_valid(page)) return invalid()

  const viewing = viewing_fields(value, session, registry)
  if (viewing instanceof Response) return viewing

  const attached = send_attached(value, sketch, session)
  if (attached instanceof Response) return attached
  if (Object.keys(value ?? {}).some((k) => !send_fields.has(k))) return invalid()

  const { selection, video } = attached
  const carried = crop !== undefined || video !== undefined
  if (!sketch && !selection && !carried && (typeof text !== 'string' || text.trim() === '')) {
    return json_error(400, 'text_required', 'Write a message, or attach a selection.')
  }

  const shared = registry.managed(session)
  const page_name = page === undefined ? null : board.page_name(page)
  const fields_sent = {
    request_id,
    ...(agent_sent && { agent_sent: true as const }),
    crop: crop?.ref,
    ...(crop?.crops && { crops: crop.crops }),
    voice: crop?.voice,
    ...(video !== undefined && { video }),
    selection,
    ...(text ? { text } : {}),
    ...(page === undefined ? {} : { page }),
    ...(page_name !== null && { page_name }),
    ...viewing,
    ...(include_sketch === undefined ? {} : { include_sketch }),
  }
  const pinned = sketch ? (hash as string) : null
  const { png, picture, more } = crop ?? {}
  const event = board.queue_event(pinned, fields_sent, png, shared, picture, more)
  if (typeof event !== 'string') {
    queued(registry, event, { session, request_id, page }, crop)
  }
  return event_response(event, sketch, hash, request_id, text)
}

// A request the board took: agents waiting are told. A recording is kept for a while on this Mac,
// to tune when to send by itself.
function queued(
  registry: BoardRegistry,
  event: { readonly unpolled?: boolean; readonly request_id?: string },
  named: { readonly session: string; readonly request_id: string; readonly page?: string },
  crop: Carried | undefined,
): void {
  const { session, request_id, page } = named
  assert(session.length > 0 && request_id.length > 0, 'a request taken is named on its board')
  if (event.unpolled) registry.requests_ready(session)

  const voice = crop?.voice
  if (voice === undefined || crop?.png === undefined) return

  assert(voice.session === session, 'a recording is kept with its own board')
  const audio = Buffer.from(crop.png, 'base64')
  assert(audio.length === voice.bytes, 'the recording kept is the one committed')
  const note = { session, request_id, ...(page && { page }), at_ms: registry.now_ms(), ref: voice }
  voice_keep_current()?.keep({ ...note, audio })
}

// What a Send names beside its words, each of this board and never with the sketch: shapes,
// or a video sent ahead of it. Or why it cannot be queued.
function send_attached(
  value: Record<string, unknown> | null,
  sketch: boolean,
  session: string,
): Response | { selection?: Selection; video?: VideoRef } {
  const { selection, video } = value ?? {}

  if (
    selection !== undefined &&
    (sketch || !selection_valid(selection) || selection.session !== session)
  ) {
    return json_error(400, 'invalid_selection', 'Attach a valid selection from this board.')
  }

  const alone = !sketch && selection === undefined

  if (video !== undefined && (!alone || !video_ref_valid(video, session))) {
    return json_error(400, 'invalid_video', 'Attach a video sent to this board, without shapes.')
  }

  assert(selection === undefined || !sketch, 'shapes go without the sketch')
  assert(video === undefined || !sketch, 'a video goes without the sketch')
  return { selection, video }
}

function event_response(
  event: ReturnType<Board['queue_event']>,
  sketch: boolean,
  hash: unknown,
  request_id: string,
  text: unknown,
) {
  if (event === 'crop_full') return json_error(409, event, 'Finish pending crops and retry.')

  if (event === 'stale_selection') {
    return json_error(409, event, 'Selected shapes changed or disappeared. Remove and reattach.')
  }

  if (event === 'selection_too_large') return json_error(413, event, selection_too_large)

  if (event === 'clock') return json_error(400, 'check_clock', 'Check the date on this device.')

  if (event === 'expired') return json_error(409, 'expired', 'Retry expired. Check board status.')

  if (event === 'conflict') return json_error(409, 'conflict', 'Request ID already used.')

  if (event === 'full') return json_error(409, 'events_full', 'The agent queue is full.')

  if (event === 'syncing') return json_error(409, 'syncing', 'Ink is syncing. Tap again to send.')

  if (event === 'video_missing') return json_error(409, event, video_missing)

  assert(event.kind === 'sketch_notify', 'the acknowledged event is the notification that was sent')
  assert(!sketch || event.sketch_hash === hash, 'the acknowledged event matches the tap')
  assert(event.request_id === request_id, 'receipt identifies the durable request')
  assert(event.text === (text || undefined), 'receipt echoes exact text, omitting empty notes')
  assert((event.include_sketch !== false) === sketch, 'receipt says whether the sketch went')
  return json_no_store(event_public(event))
}

// Holds a reader that has seen everything until the conversation changes, the wait runs out,
// or the reader goes. Everyone else is answered at once.
async function chat_held(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  session: string,
  read: () => Response | Promise<Response>,
): Promise<Response> {
  const since = url.searchParams.get('since')
  const here = url.searchParams.get('here')
  const lookup = registry.find(session) === null ? null : registry.board(session)

  if (since === null || !/^\d{1,15}$/.test(since) || lookup?.kind !== 'board') return read()

  const { events } = lookup.board

  if (events.chat().changes_count !== Number(since)) return read()

  // A reader that shows other agents connected than are is behind too.
  if (here !== null) {
    const { listening, sleeping } = listener_names(registry, session)
    if (here !== listening_key(listening, sleeping)) return read()
  }

  // A member can join, leave or be replaced between reads without ever listening.
  const roster = url.searchParams.get('roster')
  if (roster !== null) {
    const shown = registry.members(session).slice(0, agents_shown_max)
    if (roster !== listening_key(shown.map((member) => member.id))) return read()
  }

  const away = url.searchParams.get('away')
  if (away !== null && away !== away_key(registry, session)) return read()

  await wait_for_change(request, events, chat_wait_ms)
  assert(session.length > 0, 'a held reader still names its board')
  return read()
}

// What a reader sends back of the chat it shows: who is connected, the members, and what its
// agents asked on other boards.
const chat_keys = ['here', 'roster', 'away']
const key_valid = (key: string | null) => key === null || listening_key_pattern.test(key)

// The board's conversation, for any reader of the board. `since` is the change count the
// reader last saw: when nothing has changed since, the answer is that number alone.
function chat_route(url: URL, registry: BoardRegistry, session: string) {
  const since = url.searchParams.get('since')
  const behind = url.searchParams.get('away')

  if (since !== null && !/^\d{1,15}$/.test(since)) return invalid()

  if (!chat_keys.every((name) => key_valid(url.searchParams.get(name)))) return invalid()

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const held = lookup.board.events.chat()
  const { changes_count, answers_count, events, messages } = held
  const away = away_key(registry, session)
  const unchanged =
    since !== null && Number(since) === changes_count && (behind === null || behind === away)
  const crew = registry.members(session).slice(0, agents_shown_max)
  // An agent of another board that asks here is of that board's members, not of these.
  const asks = events.flatMap(({ asked }) =>
    asked === undefined ? [] : asked.board === undefined ? [asked.by, asked.to] : [asked.to],
  )
  const read = chats_heard([...events, ...messages, ...asks.map((claim) => ({ claim }))], crew)
  const members = crew.map(read)
  const agents = members.map((member) => member.label)
  assert(members.every((member, at) => member.id === crew[at]!.id), 'each agent is read as itself')
  const presence = listener_names(registry, session)
  // What agents asked one another is kept apart: it is shown in the asker's conversation, and
  // is never one of the person's requests.
  const shown = events.filter((event) => event.asked === undefined)
  const asked = unchanged ? [] : events.filter((event) => event.asked !== undefined)
  // Older answers can still find their page while the board holds the edit.
  const items = unchanged ? null : shown.map((event) => {
    const found = lookup.board.native.answer_page(event)
    const at = event.revision_answered
    const sent = event.revision_sent
    const moved = found === null && at !== undefined && sent !== undefined && at > sent
    return chat_item(event, read, moved ? (event.canvas_page ?? event.page) : found)
  })
  assert(presence.listening.length <= agents.length, 'only members listen')
  const chat: ChatResponse = {
    session,
    changes_count,
    answers_count,
    items,
    ...presence,
    ...(agents.length > 1 && { agents }),
    ...(agents.length > 0 && { crew: agents }),
    ...(members.length > 0 && { members }),
    ...agents_offer(registry, session),
    ...agent_started(registry, session),
    ...thinking_now(registry, session),
    ...gauges_now(registry, session),
    ...(asked.length > 0 && { asked: asked.map((event) => asked_shown(registry, event, read)) }),
    away,
    ...(!unchanged && asked_away(registry, session, held, read)),
    ...(!unchanged &&
      messages.length > 0 && {
        messages: messages.map(({ text, created_at_ms, answer_seq, author }) => ({
          ...(author && { author: read(author) }),
          text,
          created_at_ms,
          answer_seq,
        })),
      }),
  }
  assert(lookup.board.session === session, 'a chat is read from its own board only')
  assert(items === null || items.length === shown.length, 'every request is shown once')
  return json_no_store({ protocol: whiteboard_protocol, ...chat })
}

async function say_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  author?: BoardMember,
) {
  const body = await body_read(request, ack_body_bytes_max)

  if (!body.ok) return body.response

  const value = body.value as { key?: unknown; message?: unknown } | null

  if (
    !value ||
    typeof value.key !== 'string' ||
    !request_id_pattern.test(value.key) ||
    !reply_text_valid(value.message) ||
    Object.keys(value).length !== 2
  )
    return invalid()

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === session, 'standalone sends stay on their board')
  const sent = lookup.board.say(value.key, value.message, author)

  if (sent === 'clock') return json_error(400, sent, 'Check the date on the computer.')

  if (sent === 'expired') return json_error(409, sent, 'Expired key. Check the board chat.')

  if (sent === 'conflict') return json_error(409, sent, 'Key already used for a different text.')

  if (sent === 'full') return json_error(409, sent, 'The board chat is full. Retry in a moment.')

  assert(sent.key === value.key && sent.text === value.message, 'receipt matches durable words')
  return json_no_store({ session, key: sent.key, answer_seq: sent.answer_seq })
}

const away_key = (registry: BoardRegistry, session: string) =>
  asks_key(registry.asks_away(session).map(({ event }) => event))

// What this board's agents asked on other boards, each set after the answers given here before
// it was asked.
function asked_away(
  registry: BoardRegistry, session: string, chat: EventsChat, read: ChatsRead,
): Pick<ChatResponse, 'asked_away'> {
  const away = registry.asks_away(session)
  const answered = [
    ...chat.events.flatMap((event) =>
      event.answer_seq === undefined ? [] : [event.answered_at_ms ?? event.created_at_ms]),
    ...chat.messages.map((message) => message.created_at_ms),
  ]
  assert(answered.length <= chat.answers_count, 'every answer held was counted')
  const items = away.map(({ board, event }) => {
    const later = answered.filter((at_ms) => at_ms > event.created_at_ms).length
    const name = registry.find(board)?.name ?? board
    return asked_away_item(event, name, chat.answers_count - later, read)
  })
  assert(items.length === away.length, 'each is shown once')
  return items.length === 0 ? {} : { asked_away: items }
}

// A question as the chat shows it; one from another board names that board.
function asked_shown(registry: BoardRegistry, event: BoardEvent, read: ChatsRead) {
  const board = event.asked?.board

  if (board === undefined) return asked_item(event, undefined, read)

  const name = registry.find(board)?.name ?? null
  return asked_item(event, name ?? board, read)
}

// POST asks another agent; GET with `event` reads back what this agent asked.
function ask_hosted(scoped: ScopedRequest, member: BoardMember) {
  const { request, registry, session, url } = scoped

  if (request.method === 'GET') return asked_route(scoped, member.id)

  if (request.method !== 'POST' || url.search !== `?session=${session}`) return denied(request)

  assert(scoped.action === 'ask', 'only an ask reaches here')
  return ask_route(request, registry, session, member)
}

// The board an agent asks on: its own, or any other board, named by its id or by its name. Of
// boards that share a name, one of the asker's own project is meant; else its id must say which.
function board_asked(registry: BoardRegistry, session: string, named: unknown): string | Response {
  if (named === undefined || named === session) return session

  if (typeof named !== 'string' || named.length === 0 || named.length > 200) return invalid()

  if (registry.find(named) !== null) return named

  const alike = registry.list().filter((board) => board.name === named)
  const project = project_of(registry.projects(), session)
  const near = alike.filter((board) => project?.boards.includes(board.id))
  const found = near.length > 0 ? near : alike

  if (found.length > 1) {
    return json_error(409, 'board_ambiguous', 'Several boards share that name: give its id.')
  }

  if (found.length === 0) {
    return json_error(404, 'unknown_board', 'No such board: yink project-list names them.')
  }

  const board = found[0]!.id
  assert(registry.find(board) !== null, 'an agent reaches only a listed board')
  return board
}

// One agent asks another agent, of the same board or of any other board,
// named by its label. The request waits on that agent's board for that agent alone, as the
// person's requests do, and stays out of the person's chat.
async function ask_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  member: BoardMember,
) {
  const body = await body_read(request, request_size_bytes_max)

  if (!body.ok) return body.response

  const value = body.value as {
    key?: unknown
    to?: unknown
    message?: unknown
    board?: unknown
  } | null

  if (
    !value ||
    typeof value.key !== 'string' ||
    !request_id_pattern.test(value.key) ||
    typeof value.to !== 'string' ||
    !request_text_valid(value.message) ||
    value.message.trim() === '' ||
    Object.keys(value).length !== (value.board === undefined ? 3 : 4)
  )
    return invalid()

  const asking = agent_asked(registry, session, member, value.to, value.board)

  if (asking instanceof Response) return asking

  const { board, to, from } = asking
  const lookup = registry.board(board)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === board, 'the request waits on the board of the agent asked')
  const asker = { board: session, member: member.id }
  const waited_on = waits_on_asker(registry, asker, { board, member: to.id })
  const asked = lookup.board.ask(member, to, value.key, value.message, from, waited_on)

  if (typeof asked === 'string') return ask_refused(asked, to)

  if (asked.unpolled) registry.requests_ready(board)

  assert(asked.asked?.by.id === member.id, 'the receipt names its asker')
  assert(asked.asked.board === from?.board, 'the receipt names the asker’s board')
  const receipt = { session, event: asked.id, to: to.label, state: asked.state }
  return json_no_store(from === undefined ? receipt : { ...receipt, board })
}

type Asking = { board: string; to: BoardMember; from?: { board: string; held: number } }

// The agent named, on the board named; asked from another board, how far the requests the
// asker holds on its own board have come. Or why nobody can be asked.
// Whether the agent asked waits on the asker, from what each agent is to answer on its board.
function waits_on_asker(registry: BoardRegistry, asker: AgentPlace, asked: AgentPlace) {
  assert(asker.board !== asked.board || asker.member !== asked.member, 'an agent asks another')
  const holding = (place: AgentPlace) => {
    const there = registry.board(place.board)
    return there.kind === 'board' ? there.board.events.answering(place.member) : []
  }
  assert(registry.board(asker.board).kind === 'board', 'the asker is of an open board')
  return ask_waits_on_asker(asker, asked, holding)
}

// Why an agent's request was not queued, as the asker is told.
function ask_refused(why: string, to: BoardMember): Response {
  assert(to.label !== '', 'the agent asked has a name')

  if (why === 'too_deep') {
    return json_error(409, why, 'Too many agents asked in a row. Answer from what you have.')
  }

  if (why === 'waiting_on_you') {
    const waiting = `${to.label} is waiting on your answer to its question.`
    return json_error(409, why, `${waiting} Answer it from what you have.`)
  }

  if (why === 'clock') return json_error(400, 'check_clock', 'Check the date on the computer.')

  if (why === 'expired') return json_error(409, why, 'Expired key. Ask again with a new key.')

  if (why === 'conflict') return json_error(409, why, 'Key already used for another request.')

  assert(why === 'full', `an agent's request is refused only as above: ${why}`)
  return json_error(409, 'events_full', 'The agent queue is full.')
}

function agent_asked(
  registry: BoardRegistry,
  session: string,
  member: BoardMember,
  label: string,
  named: unknown,
): Asking | Response {
  const board = board_asked(registry, session, named)

  if (typeof board !== 'string') return board

  const elsewhere = board !== session
  const to = registry.members(board).find((m) => m.label === label)

  if (!to || (!elsewhere && to.id === member.id)) {
    const which = elsewhere ? 'that board' : 'this board'
    return json_error(404, 'unknown_agent', `Name another agent of ${which}.`)
  }

  assert(to.label === label, 'the agent named is of the board named')

  if (!elsewhere) return { board, to }

  const own = registry.board(session)

  if (own.kind !== 'board') return lookup_error(own)

  return { board, to, from: { board: session, held: own.board.events.held_hops(member.id) } }
}

// A request this agent asked, read back: its state, and its answer once it has one. One asked
// of an agent of another board is read back from that board.
function asked_route({ registry, session, url }: ScopedRequest, member: string) {
  if (url.searchParams.get('session') !== session) return invalid()

  const board = board_asked(registry, session, url.searchParams.get('board') ?? undefined)

  if (typeof board !== 'string') return board

  const lookup = registry.board(board)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const id = url.searchParams.get('event') ?? ''
  const from = board === session ? undefined : session
  const event = lookup.board.events.asked_by(id, member, from)

  if (event === null) return json_error(404, 'unknown_event', 'No such request asked by you.')

  const ended = event_state_terminal(event.state)
  assert(event.asked?.by.id === member, 'an agent reads back only what it asked')
  assert(event.asked.board === from, 'and only from its own board')
  assert(!ended || event.unpolled === undefined, 'an ended request was taken or closed')
  return json_no_store({
    session,
    ...(from !== undefined && { board }),
    event: event.id,
    to: event.asked.to.label,
    state: event.state,
    ...(event.message !== undefined && { [ended ? 'answer' : 'status']: event.message }),
  })
}

// The words an acknowledgement may carry beside its message, each refused as it is wrong.
function words_refused(state: string, draft: unknown, said: unknown, heard: unknown) {
  // The answer so far, and what the agent tells the person, come only from an agent at work,
  // and are an answer's kind of text.
  const working = (words: unknown) =>
    words === undefined || (state === 'working' && reply_text_valid(words) && words !== '')

  if (!working(draft)) {
    return json_error(400, 'invalid_message', 'A draft is up to 16 KiB of text, while working.')
  }

  if (!working(said)) {
    return json_error(400, 'invalid_message', 'What is said is up to 16 KiB of text, at work.')
  }

  // What a recording said, as its agent heard it: a request's kind of text.
  if (heard !== undefined && (!request_text_valid(heard) || heard === '')) {
    return json_error(400, 'invalid_message', 'What was heard is the words of a request.')
  }

  return null
}

async function ack_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
  member: string,
) {
  const body = await body_read(request, ack_body_bytes_max)

  if (!body.ok) return body.response

  if (!current()) return json_error(403, 'not_authorized', 'The host assignment changed.')

  type Told = {
    event?: unknown
    state?: unknown
    message?: unknown
    draft?: unknown
    heard?: unknown
    said?: unknown
    turn?: unknown
    rebind?: unknown
  }
  const value = body.value as Told | null
  const state = event_states.find((s) => s === value?.state)
  const message = value?.message
  const draft = value?.draft
  const heard = value?.heard
  const said = value?.said

  if (typeof value?.event !== 'string' || !state || state === 'queued') return invalid()

  if (!event_message_valid(state, message)) {
    return event_state_terminal(state)
      ? json_error(400, 'invalid_message', 'An answer is up to 16 KiB of text without controls.')
      : json_error(400, 'invalid_message', 'A status line is up to 280 characters.')
  }

  const refused = words_refused(state, draft, said, heard)

  if (refused !== null) return refused

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(current(), 'ACK commits in the same owner term as its body check')
  const lane = registry.managed(session) ? member : undefined
  const words = [
    draft as string | undefined,
    heard as string | undefined,
    said as string | undefined,
  ] as const
  const turn = value.turn
  if (turn !== undefined && !turn_valid(turn)) return invalid()
  const rebind = value.rebind
  if (rebind !== undefined && rebind !== true) return invalid()
  const told = [message as string | undefined, lane, ...words, turn, rebind] as const
  const event = lookup.board.event_ack(value.event, state, ...told)

  if (event === 'missing') return json_error(404, 'unknown_event', 'No such event on this board.')

  if (event === 'transition') return json_error(409, 'invalid_transition', 'Invalid event state.')

  assert(event.id === value.event && event.state === state, 'the acknowledgement matches the event')

  if (event_state_terminal(state) && registry.managed(session)) registry.requests_ready(session)

  return ack_answer(session, event)
}

function ack_answer(session: string, event: BoardEvent) {
  const heard = event.heard

  return json_no_store({
    session, event: event.id, state: event.state, ...(heard !== undefined && { heard }),
  })
}

// The host says how its agent thinks.
function thinking_hosted(scoped: ScopedRequest, member: string) {
  const { request, registry, session } = scoped
  assert(registry.members(session).some((one) => one.id === member), 'a member reports')
  if (request.method !== 'POST') return denied(request)
  return thinking_report_route(request, registry, session, member)
}

// An agent started for a workflow's run takes it, by its request id (workflow_store.ts).
async function run_hosted(scoped: ScopedRequest, id: string) {
  const { request, registry, session } = scoped
  const member = registry.members(session).find((one) => one.id === id)
  assert(member !== undefined, 'a member takes it')

  if (request.method !== 'POST') return denied(request)

  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const { request_id, agent, model, key } = (body.value ?? {}) as Record<string, unknown>
  const named = typeof request_id === 'string' && request_id_pattern.test(request_id)
  const wanted =
    model === undefined || model === null
      ? model
      : typeof model === 'string' && model_pattern.test(model)
        ? model
        : 'invalid'

  if (wanted === 'invalid') return json_error(400, 'invalid', 'Say the model whole.')

  if (key !== undefined && (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key))) {
    return json_error(400, 'invalid', 'Say the run key whole.')
  }

  if (!named || typeof agent !== 'string' || agent === '' || !registry.workflows_on()) {
    return json_error(404, 'unknown_run', 'No such run to take.')
  }

  const run = registry.workflows().read().runs.find((r) => r.request_id === request_id)
  const taken =
    run?.board === session
      ? registry.workflows().take(request_id, member, agent, wanted, key as string | undefined)
      : null
  assert(taken === null || run !== undefined, 'only a run found is taken')

  if (taken !== 'taken') return json_error(409, 'not_taken', 'The run is not there to take.')

  return json_no_store({ status: 'success', code: 'taken', request_id })
}

// The host says how much its agent has left.
function gauges_hosted(scoped: ScopedRequest, member: string) {
  const { request, registry, session } = scoped
  assert(member !== '', 'a host reports as a member')
  assert(registry.members(session).some((one) => one.id === member), 'a member reports')
  if (request.method !== 'POST') return denied(request)
  return gauges_report_route(request, registry, session, member)
}

// The host says its agent's helpers at work. One not listening has none the board keeps.
async function helpers_hosted(scoped: ScopedRequest, member: string) {
  const { request, registry, session } = scoped
  assert(registry.members(session).some((one) => one.id === member), 'a member reports')
  if (request.method !== 'POST') return denied(request)

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  if (!helpers_valid(body.value)) return json_error(400, 'invalid', 'Say the helpers whole.')

  if (!registry.helpers_set(session, member, body.value)) {
    return json_error(404, 'unavailable', 'Not listening.')
  }

  assert(helpers_valid(registry.helpers(session, member)), 'the report is kept')
  return json_no_store({ status: 'success', code: 'reported' })
}

function gauges_now(registry: BoardRegistry, session: string) {
  assert(registry.board(session).kind === 'board', 'gauges are of a board')
  const gauges = gauges_shown(registry, session)
  assert(Object.keys(gauges ?? {}).length <= registry.members(session).length, 'members only')
  return gauges === undefined ? {} : { gauges }
}

function thinking_now(registry: BoardRegistry, session: string) {
  const thinking = thinking_shown(registry, session)
  const shown = Object.keys(thinking ?? {}).length
  assert(shown <= registry.members(session).length, 'only members are shown thinking')
  return thinking === undefined ? {} : { thinking }
}
