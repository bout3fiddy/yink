// A sketch can ask to move existing shapes. Only a paired drawing page confirms.
// Reconstruct the selection from the board's copy, then guard every input to the preview.
import { randomUUID } from 'node:crypto'
import { assert } from '../shared/assert'
import { document_hash } from '../shared/document_hash'
import { sketch_moves, sketch_read, sketch_reads_max } from '../shared/living_sketch'
import { shape_is_guest } from '../shared/multiplayer'
import type { BoardRegistry } from './board_registry'
import { body_grant, body_read, json_error, lookup_error } from './http_body'
import type { NativeSceneRead } from './native_scene'
import type { SceneRequest } from './native_scene_request'

const invalid = () => json_error(409, 'changed', 'The drawing changed. Try again.')

export function sketch_plan(scene: NativeSceneRead, value: unknown): SceneRequest | null {
  const given = value as { id?: unknown; revision?: unknown; edit?: unknown } | null
  if (typeof given?.id !== 'string' || typeof given.revision !== 'string') return null
  const by_id = new Map(scene.records.map((r) => [r.id, r]))
  const owner = by_id.get(given.id)
  const sketch = sketch_read(owner?.meta)
  if (!owner || owner.typeName !== 'shape' || !sketch || sketch.roles.has(owner.id)) return null

  const moves = sketch_moves(sketch, given.edit)
  if (!moves) return null
  const ids = new Set([owner.id, ...sketch.roles.keys()])
  let page: string | undefined
  for (const id of ids) {
    const record = by_id.get(id)
    if (!record || record.typeName !== 'shape' || shape_is_guest(record)) return null
    if (record.isLocked || typeof record.parentId !== 'string') return null
    if (record.parentId.startsWith('page:')) {
      page ??= record.parentId
      if (page !== record.parentId) return null
    } else ids.add(record.parentId)
    if (ids.size > sketch_reads_max) return null
  }
  for (const r of scene.records) {
    if (r.typeName === 'binding' && r.type === 'arrow' && sketch.roles.has(String(r.fromId))) {
      ids.add(r.id)
    }
  }
  if (!page || ids.size > sketch_reads_max) return null
  // A group or frame moves with all it holds: one holding a locked shape stays, as for a script.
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
    return null
  }
  const inputs = scene.records.filter((r) => ids.has(r.id))
  if (document_hash(inputs) !== given.revision) return null

  const reads = inputs.map(({ id }) => ({ id, base_hash: scene.hashes[id]! }))
  const updates = moves.map((move) => ({
    record: { ...by_id.get(move.id)!, ...move },
    base_hash: scene.hashes[move.id]!,
  }))
  assert(ids.has(owner.id), 'the script is guarded too')
  assert(updates.length > 0, 'there is a confirmed move')
  assert(reads.length === ids.size, 'every input is guarded')
  return { reads, updates, adds: [], deletes: [] }
}

export async function sketches_route(request: Request, registry: BoardRegistry, id: string) {
  if (request.method !== 'POST') return json_error(405, 'method_not_allowed', 'Use POST.')
  const body = await body_read(request, 32 * 1024)
  if (!body.ok) return body.response

  const lookup = registry.board(id)
  if (lookup.kind !== 'board') return lookup_error(lookup)
  const { board } = lookup
  const scene = board.native.scene_read()
  const plan = sketch_plan(scene, body.value)
  if (!plan) return invalid()

  assert(board.session === id, 'the drawing belongs to this board')
  assert(scene.base_sequence > 0, 'a read has a revision')
  const edit = { request_id: randomUUID(), base_sequence: scene.base_sequence, request: plan }
  const grant = body_grant(request)
  const result = board.native.edit(edit, () => (grant?.live ?? true) && !!registry.find(id))
  return result.kind === 'written' || result.kind === 'unchanged'
    ? Response.json({ ok: true })
    : invalid()
}
