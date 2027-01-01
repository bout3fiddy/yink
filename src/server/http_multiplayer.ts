import { randomBytes } from 'node:crypto'
import { assert, AssertionError } from '../shared/assert'
import { address_join, addressed_to } from '../shared/addressed'
import { request_id_pattern, request_text_valid } from '../shared/whiteboard'
import {
  board_draw_path,
  board_id_pattern,
  board_label,
} from '../shared/board_session'
import {
  guest_draft_shapes_max,
  guest_message_length_max,
  guest_shape_id_pattern,
  path_multiplayer,
  person_name_length_max,
  shape_is_guest,
  type PeopleMessage,
} from '../shared/multiplayer'
import type { Board } from './board'
import { approval_digest } from './board_events'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, body_revoked, json_error, lookup_error } from './http_body'
import {
  guest_cookie_header,
  guest_cookie_legacy_header,
  guests_store,
} from './http_guest_gate'
import { guest_public, type GuestSession } from './guests'
import { json_no_store } from './http_sessions'
import { pairing_guest, type Pairing } from './pairing'
import { profile_name_read, profile_name_write } from './profile'

const small_body_bytes_max = 16 * 1024

export type MultiplayerContext = {
  readonly registry: BoardRegistry
  readonly home: string | null
  readonly home_file?: import('./home_file').HomeFile
  readonly owner: boolean
  readonly guest: GuestSession | null
  readonly secure: boolean
  readonly pairing: Pairing
}

export async function multiplayer_route(
  request: Request,
  url: URL,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(url.pathname.startsWith(path_multiplayer), 'only multiplayer paths come here')
  assert(!(ctx.owner && ctx.guest !== null), 'a caller is either owner or guest, never both')

  const sub = url.pathname.slice(path_multiplayer.length)

  if (sub === '/invite-info') return invite_info_route(request, url, ctx)
  if (sub === '/knock') return knock_route(request, ctx)
  if (sub === '/knock/poll') return knock_poll_route(request, ctx)
  if (sub === '/me') return me_route(request, ctx)
  if (sub === '/name') return name_route(request, ctx)

  const session = url.searchParams.get('session') ?? ''
  if (!board_id_pattern.test(session)) {
    await body_discard(request)
    return json_error(400, 'malformed_session', 'Name one valid board with ?session=<id>.')
  }

  if (ctx.guest !== null && ctx.guest.board !== session) {
    await body_discard(request)
    return json_error(403, 'guest_forbidden', 'Guest access is limited to one board.')
  }

  if (sub === '/chat') {
    if (!ctx.owner && ctx.guest === null) {
      await body_discard(request)
      return json_error(403, 'owner_only', 'Only the board owner or a guest may chat.')
    }
    return people_chat_route(request, session, ctx)
  }
  if (sub === '/draft') return draft_create_route(request, session, ctx)
  if (sub === '/draft/cancel') return draft_cancel_route(request, session, ctx)

  if (!ctx.owner) {
    await body_discard(request)
    return json_error(403, 'owner_only', 'Only the board owner may manage guests.')
  }

  if (sub === '/invite') return invite_create_route(request, session, ctx)
  if (sub === '/admit') return admit_route(request, session, ctx)
  if (sub === '/deny') return deny_route(request, session, ctx)
  if (sub === '/kick') return kick_route(request, session, ctx)
  if (sub === '/draft/decide') return draft_decide_route(request, session, ctx)

  await body_discard(request)
  return json_error(404, 'unknown_route', 'No such multiplayer route.')
}

function invite_info_route(request: Request, url: URL, ctx: MultiplayerContext): Response {
  assert(url.pathname === `${path_multiplayer}/invite-info`, 'invite info path')
  if (request.method !== 'GET') return json_error(405, 'method_not_allowed', 'Use GET.')

  const code = url.searchParams.get('code')
  const board_id = guests_store().entry_board(code)
  if (board_id === null) return json_error(404, 'invalid_code', 'This invite expired or was used.')

  const listed = ctx.registry.find(board_id)
  if (listed === null) return json_error(404, 'not_found', 'That board is no longer available.')

  const owner_name = profile_name_read(ctx.home, ctx.home_file) || 'Host'
  assert(owner_name.length > 0, 'owner display label is non-empty')
  return json_no_store({ board: board_id, board_name: board_label(listed), owner_name })
}

async function knock_route(request: Request, ctx: MultiplayerContext): Promise<Response> {
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to knock.')
  }

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const { code, name } = (body.value ?? {}) as { code?: unknown; name?: unknown }
  const board_id = guests_store().entry_board(code)
  const agents = board_id === null ? [] : ctx.registry.members(board_id).map((m) => m.label)
  const owner_name = board_id === null ? null : profile_name_read(ctx.home, ctx.home_file)
  const outcome = guests_store().knock(code, name, agents, owner_name)

  if (outcome === 'invalid_code') {
    return json_error(404, 'invalid_code', 'This invite expired or was used.')
  }
  if (outcome === 'invalid_name') {
    const msg = `Choose a plain name (1-${person_name_length_max} chars), not host or agent.`
    return json_error(400, 'invalid_name', msg)
  }
  if (outcome === 'full') return json_error(429, 'knocks_full', 'Too many guests knocking at once.')

  assert(board_id === null || outcome.board === board_id, 'knock stays on the invited board')
  return json_no_store(outcome)
}

async function knock_poll_route(request: Request, ctx: MultiplayerContext): Promise<Response> {
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to check knock status.')
  }

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const { id, secret } = (body.value ?? {}) as { id?: unknown; secret?: unknown }
  const polled = guests_store().knock_poll(id, secret, 'retry')
  if (polled === null) return json_error(404, 'unknown_knock', 'No such knock is waiting.')

  if (polled.state !== 'admitted') {
    const board_id = guests_store().knock_board(id, secret)
    const listed = board_id === null ? null : ctx.registry.find(board_id)
    const owner_name = profile_name_read(ctx.home, ctx.home_file) || 'Host'
    return json_no_store({
      ...polled,
      board_name: listed ? board_label(listed) : 'Board',
      owner_name,
    })
  }

  const board_url = board_draw_path(polled.guest.board)
  assert(board_url.startsWith('/'), 'board path is absolute')
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  headers.append('set-cookie', guest_cookie_legacy_header(polled.token, ctx.secure))
  headers.append(
    'set-cookie',
    guest_cookie_header(polled.token, polled.guest.board, ctx.secure),
  )
  return new Response(
    JSON.stringify({ state: 'admitted', guest: guest_public(polled.guest), board_url }),
    { status: 200, headers },
  )
}

function me_route(request: Request, ctx: MultiplayerContext): Response {
  assert(request.url.length > 0, 'request carries a url')
  if (request.method !== 'GET') return json_error(405, 'method_not_allowed', 'Use GET.')

  const owner_name = profile_name_read(ctx.home, ctx.home_file) ?? ''
  if (ctx.guest !== null) {
    const listed = ctx.registry.find(ctx.guest.board)
    assert(ctx.guest.board.length > 0, 'guest is bound to a board')
    return json_no_store({
      role: 'guest',
      guest: guest_public(ctx.guest),
      board_name: listed ? board_label(listed) : 'Board',
      owner_name: owner_name || 'Host',
    })
  }
  if (!ctx.owner) return json_error(403, 'not_authorized', 'Not authorized.')
  return json_no_store({ role: 'owner', owner_name })
}

async function name_route(request: Request, ctx: MultiplayerContext): Promise<Response> {
  assert(request.method.length > 0, 'name route checks method')
  if (!ctx.owner) {
    await body_discard(request)
    return json_error(403, 'owner_only', 'Only the owner may change their display name.')
  }
  if (request.method === 'GET') {
    return json_no_store({ name: profile_name_read(ctx.home, ctx.home_file) ?? '' })
  }
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use GET or POST.')
  }
  if (ctx.home === null) return json_error(503, 'no_home', 'Settings storage is unavailable.')

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const raw = (body.value as { name?: unknown } | null)?.name
  const saved = profile_name_write(ctx.home, raw, ctx.home_file)
  if (saved === null) {
    return json_error(400, 'invalid_name', `Use up to ${person_name_length_max} plain characters.`)
  }
  assert(saved.length <= person_name_length_max, 'saved owner name is bounded')
  return json_no_store({ name: saved })
}

async function invite_create_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner mints invites')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to create an invite.')
  }
  await body_discard(request)
  const denied = body_revoked(request)
  if (denied) return denied
  if (ctx.registry.find(session) === null) return lookup_error({ kind: 'not_found' })

  const { code, expires_ms } = guests_store().invite_create(session)
  const invite_url = `${pairing_guest(ctx.pairing, board_draw_path(session)).url}?guest=${code}`
  assert(invite_url.includes(`?guest=${code}`), 'invite link carries the 1-time code')
  assert(invite_url.startsWith('http://'), 'a guest comes to this computer itself')
  return json_no_store({ code, url: invite_url, expires_ms })
}

async function admit_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner admits guests')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to admit a guest.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const knock_id = (body.value as { knock_id?: unknown } | null)?.knock_id
  const result = guests_store().admit(session, knock_id)
  if (result === 'missing') return json_error(404, 'unknown_knock', 'No such guest is waiting.')
  if (result === 'full') return json_error(409, 'guests_full', 'Guest limit reached.')

  assert(result.board === session, 'admitted guest belongs to this board')
  return json_no_store({ status: 'admitted', guest: guest_public(result) })
}

async function deny_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner denies knocks')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to deny a guest.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const knock_id = (body.value as { knock_id?: unknown } | null)?.knock_id
  const ok = guests_store().deny(session, knock_id)
  if (!ok) return json_error(404, 'unknown_knock', 'No such guest is waiting.')
  assert(ok === true, 'knock was denied')
  return json_no_store({ status: 'denied' })
}

async function kick_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner kicks guests')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to end a guest session.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const { guest_id, all } = (body.value ?? {}) as { guest_id?: unknown; all?: unknown }
  if (all === true) {
    const removed = guests_store().end_board(session)
    assert(removed >= 0, 'room close count is non-negative')
    return json_no_store({ status: 'ended', removed })
  }
  if (!guests_store().kick(session, guest_id)) {
    return json_error(404, 'unknown_guest', 'No such guest is in this room.')
  }
  return json_no_store({ status: 'kicked', guest_id })
}

async function people_chat_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner || ctx.guest !== null, 'people chat requires owner or guest')

  if (request.method === 'GET') {
    const lookup = ctx.registry.board(session)
    if (lookup.kind !== 'board') return lookup_error(lookup)
    const board = lookup.board
    const messages = board.multiplayer.list_messages(ctx.guest?.admitted_order)
    const drafts = board.multiplayer.list_drafts(ctx.guest?.id ?? null)
    const owner_name = profile_name_read(ctx.home, ctx.home_file) || 'Host'
    const listed = ctx.registry.find(session)
    const board_name = listed ? board_label(listed) : 'Board'
    const guest_shapes_count = board.shapes().filter(shape_is_guest).length
    if (ctx.guest !== null) {
      return json_no_store({
        changes: board.multiplayer.changes,
        board_name,
        owner_name,
        messages,
        drafts,
        guest_shapes_count,
      })
    }
    return json_no_store({
      changes: board.multiplayer.changes,
      board_name,
      owner_name,
      messages,
      drafts,
      guests: guests_store().list(session),
      knocks: guests_store().knocks_waiting(session),
      invites: guests_store().invites_active(session),
      guest_shapes_count,
    })
  }

  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use GET or POST.')
  }

  const body = await body_read(request, small_body_bytes_max)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)
  const board = lookup.board
  const text = (body.value as { text?: unknown } | null)?.text
  const kind = ctx.guest !== null ? 'guest' : 'owner'
  const author_id = ctx.guest?.id ?? null
  const author_name = ctx.guest?.name ?? (profile_name_read(ctx.home, ctx.home_file) || 'Owner')
  const text_raw = typeof text === 'string' ? text : ''
  const before = board.multiplayer.list_messages()
  let posted: PeopleMessage | null
  try {
    posted = board.multiplayer.post_message(kind, author_id, author_name, text_raw)
  } catch (error) {
    if (error instanceof AssertionError) throw error
    posted = chat_post_landed(board, before, kind, author_id, text_raw)
    if (posted === null) throw error
  }
  if (posted === null) return json_error(400, 'invalid_text', 'Write a plain non-empty message.')

  assert(posted.author_kind === kind, 'posted message records real sender role')
  return json_no_store({ message: posted })
}

function chat_post_landed(
  board: Board,
  before: readonly PeopleMessage[],
  kind: 'owner' | 'guest',
  author_id: string | null,
  text: string,
): PeopleMessage | null {
  assert(kind === 'owner' || kind === 'guest', 'a chat post names its sender kind')
  let after: PeopleMessage[]
  try {
    after = board.multiplayer.list_messages()
  } catch {
    return null
  }
  const added = after.filter((one) => !before.some((prior) => prior.id === one.id))
  const only = added.length === 1 ? added[0]! : null
  if (only === null || only.author_kind !== kind || only.author_id !== author_id) return null
  return only.text === text.trim() ? only : null
}

function draft_shape_ids(value: unknown): string[] | Response {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    return json_error(
      400,
      'invalid_shape_ids',
      'Send scribble ids as a list of shape:<id> strings.',
    )
  }
  if (value.length > guest_draft_shapes_max) {
    return json_error(400, 'too_many_shapes', `Attach at most ${guest_draft_shapes_max} scribbles.`)
  }
  if (!value.every((id): id is string =>
    typeof id === 'string' && guest_shape_id_pattern.test(id))) {
    return json_error(400, 'invalid_shape_ids', 'Scribble ids must be shape:<id> strings.')
  }
  assert(value.length <= guest_draft_shapes_max, 'draft shape ids stay bounded')
  return value
}

async function draft_create_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'draft targets one board')
  if (request.method !== 'POST' || ctx.guest === null) {
    await body_discard(request)
    return json_error(ctx.guest === null ? 403 : 405, 'guest_draft_only', 'Guests POST drafts.')
  }
  const body = await body_read(request, small_body_bytes_max)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  const { text, shape_ids, agent, request_id } = (body.value ?? {}) as {
    text?: unknown
    shape_ids?: unknown
    agent?: unknown
    request_id?: unknown
  }
  if (request_id !== undefined && (typeof request_id !== 'string' ||
      !request_id_pattern.test(request_id))) {
    return json_error(400, 'invalid_request_id', 'Name the ask by its key.')
  }
  if (agent !== undefined && agent !== null && typeof agent !== 'string') {
    return json_error(400, 'invalid_agent', 'Name the agent by its label.')
  }
  const ids = draft_shape_ids(shape_ids)
  if (ids instanceof Response) return ids

  const target_agent = typeof agent === 'string' && agent.trim() !== '' ? agent.trim() : null
  const keyed = typeof request_id === 'string' ? request_id : null
  const by_id = new Map(lookup.board.shapes().map((s) => [s.id, s]))
  const shapes = ids.map((id) => by_id.get(id)).filter((s) => s !== undefined)
  if (shapes.length !== ids.length) {
    const asked = keyed === null ? undefined : lookup.board.multiplayer
      .list_drafts(ctx.guest.id).find((one) => one.request_id === keyed && one.state === 'pending')
    if (asked === undefined || asked.agent !== target_agent ||
        asked.text !== (typeof text === 'string' ? text : '').trim() ||
        JSON.stringify(asked.shape_ids) !== JSON.stringify([...new Set(ids)])) {
      return json_error(409, 'missing_shape', 'Some attached scribbles are no longer on the board.')
    }
    return json_no_store({ draft: asked })
  }
  const created = lookup.board.multiplayer.draft_create({
    guest_id: ctx.guest.id,
    guest_name: ctx.guest.name,
    agent: target_agent,
    text: typeof text === 'string' ? text : '',
    shapes,
    now_ms: ctx.registry.now_ms(),
    request_id: keyed,
  })
  if (created === 'invalid') return json_error(400, 'invalid_draft', 'Check the draft words.')
  if (created === 'conflict') {
    return json_error(409, 'request_conflict', 'That ask was already sent with other words.')
  }
  if (created === 'forbidden_shape') {
    return json_error(403, 'forbidden_shape', 'Guests may only attach their own scribbles.')
  }
  if (created === 'full') return json_error(409, 'drafts_full', 'Too many pending drafts.')
  if (created === 'spent') return json_error(409, 'settled', 'That ask was already sent.')

  const { shapes: _, legacy_bundle_hash: __, ...view } = created
  assert(view.bundle_hash.length === 16, 'draft is frozen by hash')
  return json_no_store({ draft: view })
}

async function draft_cancel_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'cancel targets one board')
  if (request.method !== 'POST' || ctx.guest === null) {
    await body_discard(request)
    return json_error(403, 'guest_only', 'Only the guest may withdraw their draft.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  const draft_id = (body.value as { draft_id?: unknown } | null)?.draft_id
  if (typeof draft_id !== 'string' || draft_id.length === 0) {
    return json_error(400, 'invalid_draft', 'Name the draft to cancel.')
  }
  if (lookup.board.events.approval_recorded(draft_id)) {
    lookup.board.multiplayer.draft_approved(draft_id)
  }
  if (!lookup.board.multiplayer.draft_cancel(draft_id, ctx.guest.id)) {
    return json_error(404, 'unknown_draft', 'No such pending draft.')
  }
  assert(draft_id.length > 0, 'cancelled draft was named')
  return json_no_store({ status: 'dismissed', draft_id })
}

async function draft_decide_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner accepts or dismisses guest drafts')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to decide a draft.')
  }
  const body = await body_read(request, small_body_bytes_max)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  const { draft_id, bundle_hash, action, edited_text } = (body.value ?? {}) as {
    draft_id?: unknown
    bundle_hash?: unknown
    action?: unknown
    edited_text?: unknown
  }
  if (
    typeof draft_id !== 'string' ||
    draft_id.length === 0 ||
    typeof bundle_hash !== 'string' ||
    bundle_hash.length === 0 ||
    (action !== 'accept' && action !== 'dismiss')
  ) {
    return json_error(400, 'invalid_decision', 'Provide draft_id, bundle_hash, and action.')
  }

  if (lookup.board.events.approval_recorded(draft_id)) {
    lookup.board.multiplayer.draft_approved(draft_id)
  }

  if (action === 'accept') {
    const legacy = lookup.board.multiplayer.draft_hash_legacy(draft_id)
    const prior = lookup.board.events.approval(draft_id, bundle_hash, edited_text, legacy)
    if (prior === 'conflict') return json_error(409, 'settled', 'This draft was already accepted.')
    if (prior) return json_no_store({ status: 'accepted', ...prior })
  }

  if (action === 'accept' && ctx.registry.members(session).length === 0) {
    return json_error(409, 'not_linked', 'No agent is linked to this board.')
  }

  const decided = lookup.board.multiplayer.draft_decide(draft_id, bundle_hash, action, edited_text)
  if (!decided.ok) {
    const status = decided.code === 'missing' ? 404 : decided.code === 'invalid_text' ? 400 : 409
    let message = 'No such draft is waiting on this board.'
    if (decided.code === 'settled') message = 'This draft was already decided.'
    if (decided.code === 'stale_hash') {
      message = 'The draft changed. Review it again before deciding.'
    }
    if (decided.code === 'invalid_text') {
      message = `Use plain, non-empty text up to ${guest_message_length_max} Unicode characters.`
    }
    return json_error(status, decided.code, message)
  }
  if (decided.state === 'dismissed') {
    return json_no_store({ status: 'dismissed', draft_id })
  }

  const { draft, text: approved } = decided.accepted
  const digest = approval_digest(bundle_hash, edited_text)
  const now_ms = ctx.registry.now_ms()
  return queue_accepted_draft(lookup.board, ctx.registry, draft, approved, now_ms, digest)
}

function request_id_v7(now_ms: number): string {
  assert(Number.isFinite(now_ms) && now_ms >= 0, 'uuidv7 takes a finite timestamp')
  const bytes = randomBytes(16)
  let time = Math.floor(now_ms)
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = time % 256
    time = Math.floor(time / 256)
  }
  bytes[6] = 0x70 | (bytes[6]! & 15)
  bytes[8] = 0x80 | (bytes[8]! & 63)
  const hex = bytes.toString('hex')
  const id =
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-${hex.slice(20)}`
  assert(id.length === 36, 'uuidv7 is 36 characters')
  return id
}

type AcceptedShape = import('../shared/document_hash').DocumentRecord

type AcceptedDraftMeta = {
  readonly id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly target?: string | null
  readonly bundle_hash: string
  readonly shapes: readonly AcceptedShape[]
}

function draft_composed(
  draft: AcceptedDraftMeta,
  approved_text: string,
  labels: readonly string[],
) {
  const wanted = draft.agent
  if (wanted === null) return { composed: approved_text, agent: null }
  const agent = labels.find((label) => label === wanted) ?? null
  const composed =
    agent === null ? `@${wanted} ${approved_text}` : address_join(agent, approved_text, labels)
  return { composed, agent }
}

function queue_accepted_draft(
  board: Board,
  registry: BoardRegistry,
  draft: AcceptedDraftMeta,
  approved_text: string,
  now_ms: number,
  digest: string,
): Response {
  assert(approved_text.length > 0, 'accepted prompt has text')
  const members = registry.members(board.session)
  const labels = members.map((member) => member.label)
  const { composed, agent } = draft_composed(draft, approved_text, labels)
  if (!request_text_valid(composed)) {
    return json_error(400, 'invalid_text', 'Shorten the message to fit the agent’s name.')
  }
  const wanted = draft.agent ?? draft.target ?? (members.length === 1 ? members[0]!.label : null)
  let target: (typeof members)[number] | undefined
  if (wanted !== null) {
    const named = draft.agent === null ? null : addressed_to(composed, labels)
    target = members.find((member) => member.label === wanted)
    if (target === undefined || (draft.agent !== null && (agent === null || named !== wanted))) {
      return json_error(
        409, 'agent_gone', 'This draft can no longer be sent to the agent it names.',
      )
    }
  }
  const request_id = request_id_v7(now_ms)
  const shared = registry.managed(board.session)
  let event
  try {
    event = board.queue_accepted_guest_draft(
      {
        request_id,
        text: composed,
        guest_name: draft.guest_name,
        approval: {
          draft: draft.id,
          digest,
          ...(target === undefined ? {} : { target }),
        },
        shapes: draft.shapes,
      },
      shared,
    )
  } catch (error) {
    if (error instanceof AssertionError) throw error
    if (board.events.chat().events.some((e) => e.request_id === request_id)) {
      board.multiplayer.draft_committed(draft.id)
      throw error
    }

    return json_error(503, 'storage_failure', 'Could not save this request. Check storage.')
  }
  if (typeof event === 'string') {
    return json_error(409, event, 'Could not enqueue the approved draft right now.')
  }
  board.multiplayer.draft_committed(draft.id)
  if (event.unpolled) registry.requests_ready(board.session)
  assert(event.request_id === request_id, 'queued event matches request id')
  return json_no_store({ status: 'accepted', event_id: event.id, request_id })
}
