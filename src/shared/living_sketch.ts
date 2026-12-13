// A sketch names roles on existing shapes. No reparenting, and no global meaning for a role.
// The controls are the subset that take presses. Only writable roles may propose placements.
import { assert } from './assert'
import {
  script_edit_read,
  script_read,
  script_source_bytes_max,
  type ShapeChange,
} from './board_script'

export const sketch_path = '/api/sketches'
export const sketch_size_max = 128
export const sketch_reads_max = 512

export type Sketch = {
  source: string
  action: string
  roles: Map<string, string>
  controls: Set<string>
  starts: Set<string>
  writable: Set<string>
}

export type SketchCheck =
  | { readonly ok: true; readonly sketch: Sketch }
  | { readonly ok: false; readonly error: string }

const shape_id_pattern = /^shape:[\w.-]{1,128}$/
const short = (s: unknown): s is string =>
  typeof s === 'string' && s.trim().length > 0 && s.length <= 64

export function sketch_present(meta: unknown): boolean {
  assert(sketch_size_max > 0, 'a sketch has a bounded size')
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return false
  const held = meta as Record<string, unknown>
  assert(typeof held === 'object', 'meta is an object')
  return Object.hasOwn(held, 'sketch') && held.sketch !== undefined
}

type RolesCheck =
  | { readonly ok: true; readonly roles: Map<string, string> }
  | { readonly ok: false; readonly error: string }

function roles_check(names: unknown): RolesCheck {
  assert(sketch_size_max >= 1, 'roles have a positive bound')
  if (!names || typeof names !== 'object' || Array.isArray(names)) {
    return { ok: false, error: 'meta.sketch.roles must map role names to shape id arrays' }
  }
  const roles = new Map<string, string>()
  for (const [role, ids] of Object.entries(names)) {
    if (!short(role)) {
      return { ok: false, error: 'meta.sketch.roles keys must be 1 to 64 characters' }
    }
    if (!Array.isArray(ids) || !ids.length) {
      return {
        ok: false,
        error: `meta.sketch.roles.${role} must be a non-empty array of shape ids`,
      }
    }
    for (const id of ids) {
      if (typeof id !== 'string' || !shape_id_pattern.test(id)) {
        return { ok: false, error: `meta.sketch.roles.${role} has invalid shape id` }
      }
      if (roles.has(id)) {
        return { ok: false, error: `meta.sketch.roles.${role} repeats ${id}` }
      }
      if (roles.size >= sketch_size_max) {
        return { ok: false, error: `meta.sketch.roles exceeds ${sketch_size_max} shapes` }
      }
      roles.set(id, role)
    }
  }
  if (!roles.size) return { ok: false, error: 'meta.sketch.roles must name at least one shape' }
  assert(roles.size <= sketch_size_max, 'the sketch has a bounded selection')
  return { ok: true, roles }
}

function list_check(
  field: 'controls' | 'starts' | 'writable',
  value: unknown,
  names: object,
): { ok: true; set: Set<string> } | { ok: false; error: string } {
  assert(['controls', 'starts', 'writable'].includes(field), 'list field is known')
  if (!Array.isArray(value)) {
    return { ok: false, error: `meta.sketch.${field} must be an array of role names` }
  }
  for (const item of value) {
    if (!short(item) || !Object.hasOwn(names, item)) {
      const label = typeof item === 'string' ? ` "${item.slice(0, 64)}"` : ''
      return { ok: false, error: `meta.sketch.${field} names unknown role${label}` }
    }
  }
  const set = new Set(value as string[])
  assert(set.size <= value.length, 'deduplicated role names are bounded')
  return { ok: true, set }
}

export function sketch_check(meta: unknown): SketchCheck {
  const given = (meta as { sketch?: unknown } | null)?.sketch
  if (!given || typeof given !== 'object' || Array.isArray(given)) {
    return { ok: false, error: 'meta.sketch must be an object' }
  }
  const record = given as Record<string, unknown>
  const script = script_read({ script: record })
  if (!script) {
    return {
      ok: false,
      error: `meta.sketch.source must be a non-empty string up to ${script_source_bytes_max} bytes`,
    }
  }
  if (!short(record.action)) {
    return { ok: false, error: 'meta.sketch.action must be 1 to 64 characters' }
  }
  const roles = roles_check(record.roles)
  if (!roles.ok) return roles
  const controls = list_check('controls', record.controls ?? [], record.roles as object)
  if (!controls.ok) return controls
  const starts = record.starts === undefined
    ? controls : list_check('starts', record.starts, record.roles as object)
  if (!starts.ok) return starts
  for (const role of starts.set) {
    if (!controls.set.has(role)) {
      return { ok: false, error: 'meta.sketch.starts may only name controls' }
    }
  }
  const writable = list_check('writable', record.writable ?? [], record.roles as object)
  if (!writable.ok) return writable

  assert(roles.roles.size <= sketch_size_max, 'the sketch has a bounded selection')
  assert(roles.roles.size > 0, 'there is a drawing')
  return {
    ok: true,
    sketch: {
      action: record.action,
      source: script.source,
      roles: roles.roles,
      controls: controls.set,
      starts: starts.set,
      writable: writable.set,
    },
  }
}

export function sketch_read(meta: unknown): Sketch | null {
  assert(sketch_size_max > 0, 'sketch read is bounded')
  const checked = sketch_check(meta)
  assert(!checked.ok || checked.sketch.roles.size > 0, 'a read sketch has roles')
  return checked.ok ? checked.sketch : null
}

// Every shape id named in meta.sketch.roles, for placeholder checking and rewriting.
export function sketch_role_ids(meta: unknown): string[] {
  assert(sketch_size_max > 0, 'role extraction is bounded')
  const checked = sketch_check(meta)
  const ids = checked.ok ? [...checked.sketch.roles.keys()] : []
  assert(ids.length <= sketch_size_max, 'extracted role ids are bounded')
  return ids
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
