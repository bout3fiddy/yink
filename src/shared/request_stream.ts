import { board_id_pattern } from './board_session'
import { person_name_clean } from './multiplayer'
import { member_label_valid } from './board_member'
import { selection_bytes_max, selection_delivery_valid } from './chat_selection'
import { assert } from './assert'
import { thinking_wanted_valid, type ThinkingWanted } from './agent_models'
import { document_hash_pattern } from './constants'
import { gifs_told_valid, type GifTold } from './gifs'
import {
  delivery_text,
  event_carried_here,
  event_request_complete,
  event_state_terminal,
  request_id_pattern,
  request_size_bytes_max,
  request_text_valid,
  type Binding,
  type BoardEvent,
  whiteboard_path,
  whiteboard_protocol,
  workflow_mark_valid,
} from './whiteboard'

export const stream_path = `${whiteboard_path}listen`

// One bounded Unicode note, JSON escapes, scope and identifiers. Optional selected records only.
export const stream_frame_bytes_max = 32 * 1024
assert(
  request_size_bytes_max + selection_bytes_max + 1024 < stream_frame_bytes_max,
  'request, selected records and delivery envelope fit one frame',
)
export const stream_detached = 4403
export const stream_busy = 4409

// `gifs` is what is known in words of the GIFs among its pictures.
// `thinking` is the level the person chose for the agent, when it is not the one it works at.
export function request_frame(
  session: string,
  owner: string,
  event: BoardEvent,
  thinking?: ThinkingWanted,
  gifs?: readonly GifTold[],
): string {
  const { id, kind, created_at_ms, state, request_id, include_sketch } = event
  assert(kind === 'sketch_notify', 'retired kinds never wake a listener')
  assert(!event.unpolled, 'persist exposure before writing to the socket')
  assert(!event_state_terminal(state), 'answers never enter the request stream')
  assert(event_request_complete(event), 'words alone must carry the request text')
  assert(!event.selection || event.selection.session === session, 'stream only this board’s shapes')
  assert(!event.crop || event.crop.session === session, 'stream only this board’s crop reference')
  assert(!event.voice || event.voice.session === session, 'stream only this board’s recording')
  assert(!event.video || event.video.session === session, 'stream only this board’s video')
  assert(gifs === undefined || (!!event.crop && gifs_told_valid(gifs)), 'words are of its pictures')
  const sketch_hash = include_sketch === false ? undefined : event.sketch_hash
  const frame = JSON.stringify({
    protocol: whiteboard_protocol,
    session,
    owner,
    id,
    kind,
    created_at_ms,
    state,
    request_id,
    text: delivery_text(event),
    workflow: event.workflow,
    agent_sent: event.agent_sent,
    guest_name: event.guest_name,
    page: event.page,
    page_name: event.page_name,
    viewing_board: event.viewing_board,
    viewing_board_name: event.viewing_board_name,
    viewing_page: event.viewing_page,
    viewing_page_name: event.viewing_page_name,
    include_sketch,
    sketch_hash,
    crop: event.crop,
    crops: event.crops,
    gifs,
    voice: event.voice,
    video: event.video,
    selection: event.selection,
    selected_shapes: event.selected_shapes,

    // Asked by another agent, by its name: the answer goes back to it. One of another board of
    // the project names that board, so it can be asked back there.
    asked_by: event.asked?.by.label,
    asked_from: event.asked?.board,
    thinking,
  })
  assert(thinking === undefined || thinking_wanted_valid(thinking), 'a level chosen is whole')
  assert(Buffer.byteLength(frame) <= stream_frame_bytes_max, 'one journal request fits a frame')
  return frame
}

// What this listener knows of each thing a request carries. A board newer than the listener
// may say more of them: the listener keeps what it knows and drops the rest, so it reads the
// request still, where it had refused the whole frame and stopped listening.
const carried_keys = {
  crop: ['session', 'width', 'height', 'bytes', 'sha256'],
  video: ['session', 'type', 'bytes', 'sha256', 'seconds'],
  voice: ['session', 'type', 'seconds', 'bytes', 'sha256', 'peaks', 'early', 'raw'],
} as const

function known(carried: unknown, keys: readonly string[]): unknown {
  if (!carried || typeof carried !== 'object' || Array.isArray(carried)) return carried

  const said = carried as Record<string, unknown>
  const kept = Object.fromEntries(keys.filter((key) => key in said).map((key) => [key, said[key]]))
  assert(Object.keys(kept).length <= keys.length, 'only what is known is kept')
  return kept
}

function carried_known<T extends Record<string, unknown>>(value: T): T {
  const { crop, crops, video, voice } = value
  const pictures = Array.isArray(crops)
    ? crops.map((picture) => known(picture, carried_keys.crop))
    : crops
  return {
    ...value,
    crop: known(crop, carried_keys.crop),
    crops: pictures,
    video: known(video, carried_keys.video),
    voice: known(voice, carried_keys.voice),
  } as T
}

function request_line_valid(value: Record<string, any>, binding: Binding): boolean {
  assert(binding.session.length > 0, 'binding names a session')
  assert(binding.owner.length > 0, 'binding names an owner')
  const { protocol, session, owner, id, kind, created_at_ms, state, request_id, text } = value
  const { include_sketch, sketch_hash, selection, selected_shapes } = value
  const { asked_by, asked_from, agent_sent, guest_name, workflow } = value

  if (!selection_delivery_valid(selection, selected_shapes, include_sketch, binding.session)) {
    return false
  }

  if (
    protocol !== whiteboard_protocol ||
    session !== binding.session ||
    owner !== binding.owner ||
    kind !== 'sketch_notify' ||
    typeof id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(id) ||
    !Number.isSafeInteger(created_at_ms) ||
    created_at_ms < 0 ||
    !['queued', 'received', 'working'].includes(state) ||
    (request_id !== undefined &&
      (typeof request_id !== 'string' || !request_id_pattern.test(request_id))) ||
    (text !== undefined && !request_text_valid(text)) ||
    (include_sketch !== undefined && typeof include_sketch !== 'boolean') ||
    !event_request_complete(value) ||
    !event_carried_here(value, session) ||
    !asker_valid(asked_by, asked_from) ||
    (workflow !== undefined && !workflow_mark_valid(workflow)) ||
    (agent_sent !== undefined && agent_sent !== true) ||
    !guest_valid(guest_name)
  )
    return false

  return include_sketch === false
    ? sketch_hash === undefined
    : typeof sketch_hash === 'string' && document_hash_pattern.test(sketch_hash)
}

// Whitelist the output fields, even from a local peer. In particular, never forward an answer,
// credential or scene metadata from a frame received on a words-only request.
export function request_line(frame: unknown, binding: Binding): string | null {
  const parsed = frame_object(frame)

  if (parsed === null) return null

  const value = carried_known(parsed)

  if (!request_line_valid(value, binding)) return null

  return `${JSON.stringify({
    protocol: value.protocol,
    session: value.session,
    owner: value.owner,
    id: value.id,
    kind: value.kind,
    created_at_ms: value.created_at_ms,
    state: value.state,
    request_id: value.request_id,
    text: value.text,
    workflow: value.workflow,
    page: value.page,
    page_name: value.page_name,
    viewing_board: value.viewing_board,
    viewing_board_name: value.viewing_board_name,
    viewing_page: value.viewing_page,
    viewing_page_name: value.viewing_page_name,
    include_sketch: value.include_sketch,
    sketch_hash: value.sketch_hash,
    crop: value.crop,
    crops: value.crops,
    pictures_count: value.crops ? 1 + value.crops.length : undefined,
    // Words of a GIF it cannot read are let be: the picture is still there.
    gifs: value.crop && gifs_told_valid(value.gifs) ? value.gifs : undefined,
    voice: value.voice,
    video: value.video,
    selection: value.selection,
    selected_shapes: value.selected_shapes,
    asked_by: value.asked_by,
    asked_from: value.asked_from,
    agent_sent: value.agent_sent,
    guest_name: value.guest_name,
    // A level the listener cannot read is let be: the request is still the agent's to take.
    thinking: thinking_wanted_valid(value.thinking) ? value.thinking : undefined,
  })}\n`
}

// A frame as an object, or null for one too long, or not JSON, or not an object.
function frame_object(frame: unknown): Record<string, any> | null {
  if (typeof frame !== 'string' || Buffer.byteLength(frame) > stream_frame_bytes_max) return null

  try {
    const value = JSON.parse(frame)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

// A guest's name as a request says it: none, or a plain one.
export const guest_valid = (name: unknown) =>
  name === undefined || person_name_clean(name) === name

// Who asked, as a request says it: none, or another agent by its name, with its board when that
// is another board of the project, named by its id.
export function asker_valid(by: unknown, from: unknown): boolean {
  if (by === undefined) return from === undefined

  return member_label_valid(by) && (from === undefined || asked_board_valid(from))
}

const asked_board_valid = (value: unknown) =>
  typeof value === 'string' && board_id_pattern.test(value)
