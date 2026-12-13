// A sketch names roles on existing shapes. No reparenting, and no global meaning for a role.
// The controls are the subset that take presses. Only writable roles may propose placements.
import { assert } from './assert'
import { script_edit_read, script_read, type ShapeChange } from './board_script'

export const sketch_path = '/api/sketches'
export const sketch_size_max = 128
export const sketch_reads_max = 512

export type Sketch = {
  source: string
  action: string
  roles: Map<string, string>
  controls: Set<string>
  writable: Set<string>
}

const short = (s: unknown): s is string =>
  typeof s === 'string' && s.trim().length > 0 && s.length <= 64

export function sketch_read(meta: unknown): Sketch | null {
  const given = (meta as { sketch?: Record<string, unknown> } | null)?.sketch
  const script = script_read({ script: given })
  if (!script || !given || !short(given.action)) return null

  const { action, roles: names, controls = [], writable = [] } = given
  if (!names || typeof names !== 'object' || Array.isArray(names)) return null

  const roles = new Map<string, string>()
  for (const [role, ids] of Object.entries(names)) {
    if (!short(role) || !Array.isArray(ids) || !ids.length) return null
    for (const id of ids) {
      if (typeof id !== 'string' || !/^shape:[\w.-]{1,128}$/.test(id)) return null
      if (roles.has(id) || roles.size >= sketch_size_max) return null
      roles.set(id, role)
    }
  }
  if (!roles.size) return null
  const named = (v: unknown) => short(v) && Object.hasOwn(names, v)
  if (!Array.isArray(controls) || !Array.isArray(writable)) return null
  if (!controls.every(named) || !writable.every(named)) return null

  assert(roles.size <= sketch_size_max, 'the sketch has a bounded selection')
  assert(roles.size > 0, 'there is a drawing')
  return { action, source: script.source, roles,
    controls: new Set(controls), writable: new Set(writable) }
}

// A proposal can move existing objects. No additions, erasures or arbitrary props.
// Use the same parser at the worker boundary and again on the computer that owns the board.
export function sketch_moves(sketch: Sketch, edit: unknown): readonly ShapeChange[] | null {
  const read = script_edit_read(edit)
  if (!read || read.remove.length || read.add.length) return null
  for (const change of read.update) {
    const role = sketch.roles.get(change.id)
    if (!role || !sketch.writable.has(role)) return null
    if (Object.keys(change).some((k) => !['id', 'x', 'y', 'rotation'].includes(k))) return null
    if (change.x === undefined && change.y === undefined && change.rotation === undefined) {
      return null
    }
  }
  assert(read.update.length > 0, 'an edit changes something')
  assert(read.update.length <= sketch.roles.size, 'each shape moves once')
  return read.update
}
