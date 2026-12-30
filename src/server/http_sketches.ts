import { randomUUID } from 'node:crypto'
import { assert } from '../shared/assert'
import { script_edit_problem, script_edit_read } from '../shared/board_script'
import { document_hash } from '../shared/document_hash'
import { sketch_moves, sketch_read, sketch_reads_max, type Sketch } from '../shared/living_sketch'
import { shape_is_guest } from '../shared/multiplayer'
import type { BoardRegistry } from './board_registry'
import { body_grant, body_read, json_error, lookup_error } from './http_body'
import { native_outcome_reply } from './http_native'
import type { NativeSceneRead } from './native_scene'
import type { SceneRecord } from './native_room_view'
import type { SceneRequest } from './native_scene_request'

type SketchPlanResult =
  | { readonly ok: true; readonly plan: SceneRequest }
  | { readonly ok: false; readonly stale: boolean; readonly error: string }
type SketchScope = { ok: true; page: string } | { ok: false; error: string }

const refused = (error: string): SketchPlanResult => ({ ok: false, stale: false, error })
const scope_refused = (error: string): SketchScope => ({ ok: false, error })
const keys_only = (value: object, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key))

function sketch_edit_refusal(sketch: Sketch, edit: unknown): string {
  const read = script_edit_read(edit)
  if (!read) return script_edit_problem(edit) ?? 'The edit is not a valid sketch move.'
  if (read.remove.length || read.add.length) return 'A sketch move adds and removes no shapes.'
  for (const change of read.update) {
    const role = sketch.roles.get(change.id)
    if (!role) return 'A moved shape is not named by the sketch roles.'
    if (!sketch.writable.has(role)) return `The role ${role} is not writable.`
    if (Object.keys(change).some((k) => !['id', 'x', 'y', 'rotation'].includes(k))) {
      return 'A sketch move sets only x, y or rotation.'
    }
    if (change.x === undefined && change.y === undefined && change.rotation === undefined) {
      return 'A move sets x, y or rotation.'
    }
  }
  return 'The edit is not a valid sketch move.'
}

function sketch_scope(
  scene: NativeSceneRead,
  by_id: Map<string, SceneRecord>,
  ids: Set<string>,
  roles: ReadonlyMap<string, string>,
): SketchScope {
  let page: string | undefined
  for (const id of ids) {
    const record = by_id.get(id)
    if (!record) return scope_refused('The sketch names a missing shape.')
    if (record.typeName !== 'shape') return scope_refused('Every sketch role must name a shape.')
    if (shape_is_guest(record)) return scope_refused('A guest shape cannot move in a sketch.')
    if (record.isLocked) return scope_refused('A locked shape cannot move in a sketch.')
    const parent = record.parentId
    if (typeof parent !== 'string') return scope_refused('A sketch shape must have a parent.')
    if (parent.startsWith('page:')) {
      page ??= parent
      if (page !== parent) return scope_refused('Every sketch shape must be on one page.')
    } else ids.add(parent)
    if (ids.size > sketch_reads_max) {
      return scope_refused(`A sketch guards at most ${sketch_reads_max} shapes.`)
    }
  }
  for (const r of scene.records) {
    if (r.typeName === 'binding' && r.type === 'arrow' && roles.has(String(r.fromId))) ids.add(r.id)
  }
  if (!page) return scope_refused('A sketch needs at least one shape on a page.')
  if (ids.size > sketch_reads_max) {
    return scope_refused(`A sketch guards at most ${sketch_reads_max} shapes.`)
  }
  return { ok: true, page }
}

function sketch_plan_result(scene: NativeSceneRead, value: unknown): SketchPlanResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return refused('Send a sketch move with id, revision and edit.')
  }
  const given = value as { id?: unknown; revision?: unknown; edit?: unknown }
  if (!keys_only(value, ['id', 'revision', 'edit'])) {
    return refused('Send only id, revision and edit.')
  }
  if (typeof given.id !== 'string' || typeof given.revision !== 'string') {
    return refused('Name the sketch owner id and the revision it was read at.')
  }
  const by_id = new Map(scene.records.map((r) => [r.id, r]))
  const owner = by_id.get(given.id)
  const sketch = sketch_read(owner?.meta)
  if (!owner || owner.typeName !== 'shape' || !sketch || sketch.roles.has(owner.id)) {
    return refused('That shape is not the owner of a living sketch.')
  }
  const moves = sketch_moves(sketch, given.edit)
  if (!moves) return refused(sketch_edit_refusal(sketch, given.edit))
  const ids = new Set([owner.id, ...sketch.roles.keys()])
  const scope = sketch_scope(scene, by_id, ids, sketch.roles)
  if (!scope.ok) return refused(scope.error)
  const moved = new Set(moves.map((move) => move.id))
  const held = (id: unknown) => {
    let at = by_id.get(String(id))
    for (let depth = 0; at?.typeName === 'shape' && depth < scene.records.length; depth++) {
      if (moved.has(at.id)) return true
      at = by_id.get(String(at.parentId))
    }
    return false
  }
  if (scene.records.some((r) => r.typeName === 'shape' && r.isLocked && held(r.parentId))) {
    return refused('A moved group holds a locked shape.')
  }
  const inputs = scene.records.filter((r) => ids.has(r.id))
  if (document_hash(inputs) !== given.revision) {
    return { ok: false, stale: true, error: 'The drawing changed. Try again.' }
  }
  const reads = inputs.map(({ id }) => ({ id, base_hash: scene.hashes[id]! }))
  const updates = moves.map((move) => ({
    record: { ...by_id.get(move.id)!, ...move },
    base_hash: scene.hashes[move.id]!,
  }))
  assert(ids.has(owner.id), 'the script is guarded too')
  assert(updates.length > 0, 'there is a confirmed move')
  assert(reads.length === ids.size, 'every input is guarded')
  return { ok: true, plan: { reads, updates, adds: [], deletes: [] } }
}

export function sketch_plan(scene: NativeSceneRead, value: unknown): SceneRequest | null {
  const result = sketch_plan_result(scene, value)
  return result.ok ? result.plan : null
}

export async function sketches_route(request: Request, registry: BoardRegistry, id: string) {
  if (request.method !== 'POST') return json_error(405, 'method_not_allowed', 'Use POST.')
  const body = await body_read(request, 32 * 1024)
  if (!body.ok) return body.response
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') return lookup_error(lookup)
  const { board } = lookup
  const scene = board.native.scene_read()
  const result = sketch_plan_result(scene, body.value)
  if (!result.ok) {
    return result.stale
      ? json_error(409, 'changed', result.error)
      : json_error(400, 'invalid_request', result.error)
  }
  assert(board.session === id, 'the drawing belongs to this board')
  assert(scene.base_sequence > 0, 'a read has a revision')
  const plan = result.plan
  const edit = { request_id: randomUUID(), base_sequence: scene.base_sequence, request: plan }
  const grant = body_grant(request)
  const outcome = board.native.edit(edit, () => (grant?.live ?? true) && !!registry.find(id))
  const reply = native_outcome_reply(board.session, outcome)
  if (reply.ok) return Response.json({ ok: true })
  return json_error(reply.status, reply.code, reply.message, reply.extra)
}
