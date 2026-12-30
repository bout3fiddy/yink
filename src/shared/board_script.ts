import { assert } from './assert'
import { document_hash } from './document_hash'

export const script_key = 'script'
export const script_source_bytes_max = 48 * 1024

export const script_edit_changes_max = 64
export const script_edits_burst_max = 20
export const script_edits_per_second = 10
export const script_ids_max = 256
export const script_poses_max = 256
export const script_text_length_max = 2000
export const script_scene_shapes_max = 2000

export const script_meta_bytes_max = 2048

export const script_scale_max = 1000

export const script_edit_refused = {
  shapes: 'a shape is missing, locked or a script',
  rate: 'too many edits: wait and try again',
  screen: 'this screen does not edit',
  props: 'props tldraw refuses',
} as const

export const script_props_bytes_max = 16 * 1024

export const script_tone_hz_min = 20
export const script_tone_hz_max = 20000
export const script_tone_at_max = 600
export const script_tone_for_min = 0.01
export const script_tone_for_max = 30
export const script_tones_max = 256
export const script_waves = ['sine', 'square', 'triangle', 'sawtooth'] as const

export type Script = { readonly source: string; readonly hash: string }

const id_pattern = /^shape:[\w.-]{1,128}$/
const add_types = ['geo', 'text', 'note'] as const

export function script_read(meta: unknown): Script | null {
  const held = meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
  const value = held[script_key] as { source?: unknown } | null | undefined
  const source = value !== null && typeof value === 'object' ? value.source : undefined

  if (typeof source !== 'string' || source.trim() === '') return null

  if (new TextEncoder().encode(source).length > script_source_bytes_max) return null

  const hash = document_hash([{ id: 'script', typeName: 'script', source } as never])
  assert(hash.length > 0, 'a script is known by its content')
  assert(source.length <= script_source_bytes_max, 'a script that is read is bounded')
  return { source, hash }
}

export function shape_has_live(meta: unknown): boolean {
  const held = meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
  return 'live' in held
}

export type ShapeChange = {
  readonly id: string
  readonly x?: number
  readonly y?: number
  readonly rotation?: number
  readonly opacity?: number
  readonly text?: string
  readonly props?: Readonly<Record<string, unknown>>
}
export type ShapeAdd = {
  readonly type: (typeof add_types)[number]
  readonly x: number
  readonly y: number
  readonly w?: number
  readonly h?: number
  readonly text?: string
}
export const change_moves = (change: ShapeChange): boolean =>
  Object.keys(change).some((key) => key !== 'id' && key !== 'text' && key !== 'props')
export type ScriptEdit = {
  readonly update: readonly ShapeChange[]
  readonly remove: readonly string[]
  readonly add: readonly ShapeAdd[]
}

export type Pose = {
  readonly id: string
  readonly x?: number
  readonly y?: number
  readonly rotation?: number
  readonly scale?: number | { readonly x: number; readonly y: number }
  readonly opacity?: number
}

export function pose_back(pose: Pose): boolean {
  const { x, y, rotation, scale, opacity } = pose
  assert(typeof pose.id === 'string', 'a pose names a shape')
  assert(opacity === undefined || (opacity >= 0 && opacity <= 1), 'a pose is read before use')
  return [x, y, rotation, scale, opacity].every((value) => value === undefined)
}

export type SceneShape = {
  readonly id: string
  readonly type: string
  readonly parent: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly rotation: number
  readonly text: string
  readonly shown: boolean
  readonly meta: Readonly<Record<string, unknown>>
}

const byte_length = (text: string) => new TextEncoder().encode(text).length

export function script_meta(meta: unknown): Record<string, unknown> {
  const held = meta !== null && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
  const told: Record<string, unknown> = {}
  let bytes = 2
  let separator = 0

  for (const [key, value] of Object.entries(held)) {
    if (key === script_key || key === 'sketch') continue

    const json = JSON.stringify(value)
    const entry =
      json === undefined ? null : byte_length(JSON.stringify(key) + json) + 1 + separator

    if (entry === null || bytes + entry > script_meta_bytes_max) continue

    Object.defineProperty(told, key, {
      value: JSON.parse(json),
      configurable: true,
      enumerable: true,
      writable: true,
    })
    bytes += entry
    separator = 1
  }

  assert(bytes <= script_meta_bytes_max, 'a meta told is bounded')
  assert(!(script_key in told), 'a script is not told its own text')
  return told
}

export type Drag = {
  readonly id: string
  readonly phase: 'start' | 'move' | 'end' | 'cancel'
  readonly x: number
  readonly y: number
}

export type Tone = {
  readonly hz: number
  readonly at: number
  readonly for: number
  readonly gain: number
  readonly wave: (typeof script_waves)[number]
}

export const sketch_path_colors = [
  'green',
  'ink',
  'lead',
  'amber',
  'rose',
  'guest',
  'sprout',
] as const
export type SketchPathColor = (typeof sketch_path_colors)[number]
export const sketch_path_widths = ['thin', 'medium', 'thick'] as const
export type SketchPathWidth = (typeof sketch_path_widths)[number]
export type SketchPoint = { readonly x: number; readonly y: number }
export type SketchPath = {
  readonly points: readonly SketchPoint[]
  readonly color: SketchPathColor
  readonly width: SketchPathWidth
}
export type SketchPaths = readonly SketchPath[]

export type ScriptRequest =
  | { readonly kind: 'paths'; readonly paths: SketchPaths }
  | { readonly kind: 'tone'; readonly tone: Tone }
  | { readonly kind: 'hush' | 'end' }
  | { readonly kind: 'hide' | 'show' | 'grab'; readonly ids: readonly string[] }
  | { readonly kind: 'look'; readonly ids: readonly string[]; readonly line?: number }
  | { readonly kind: 'pose'; readonly poses: readonly Pose[] }
  | { readonly kind: 'label'; readonly id: string; readonly text: string | null }
  | { readonly kind: 'choose'; readonly control: string; readonly value: string }
  | { readonly kind: 'edit'; readonly call: number; readonly edit: ScriptEdit }
  | { readonly kind: 'failed'; readonly message: string }

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7
const within = (value: unknown, low: number, high: number): boolean =>
  value === undefined || (finite(value) && value >= low && value <= high)
const unplain =
  /[\0-\x08\x0b-\x1f\x7f-\x9f\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/u
const words_plain = (value: string) => !unplain.test(value)
const words = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= script_text_length_max && words_plain(value)
const ids_valid = (value: unknown, max: number): value is string[] =>
  Array.isArray(value) &&
  value.length <= max &&
  Array.from(value).every((id) => typeof id === 'string' && id_pattern.test(id))
const keys_only = (value: object, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key))

function change_problem(value: unknown): string | null {
  const change = value as ShapeChange | null

  if (change === null || typeof change !== 'object') return 'A move is an object.'
  assert(value !== undefined, 'a change to check is given')

  if (!keys_only(change, ['id', 'x', 'y', 'rotation', 'opacity', 'text', 'props'])) {
    return 'A move sets only id, x, y, rotation, opacity, text or props.'
  }
  if (!ids_valid([change.id], 1)) return 'A move names a shape id.'
  if (!within(change.x, -1e7, 1e7)) return 'x is a number from -10000000 to 10000000.'
  if (!within(change.y, -1e7, 1e7)) return 'y is a number from -10000000 to 10000000.'
  if (!within(change.rotation, -1e3, 1e3)) return 'rotation is a number from -1000 to 1000.'
  if (!within(change.opacity, 0, 1)) return 'opacity is a number from 0 to 1.'
  if (change.text !== undefined && !words(change.text)) {
    return 'text is at most 2000 plain characters.'
  }
  if (change.props !== undefined && !props_valid(change.props)) {
    return 'props is a plain JSON object within 16 KB.'
  }
  return null
}

const json_escape_twins = [0x08, 0x09, 0x0a, 0x0c, 0x0d]

const json_words = (text: string, left: number): number | null => {
  if (text.length + 2 > left) return null
  let bytes = 2
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at)
    const next = at + 1 < text.length ? text.charCodeAt(at + 1) : 0
    let step = 3
    if (unit >= 0xd800 && unit <= 0xdbff) step = next >= 0xdc00 && next <= 0xdfff ? 4 : 6
    else if (unit >= 0xdc00 && unit <= 0xdfff) step = 6
    else if (unit < 0x20) step = json_escape_twins.includes(unit) ? 2 : 6
    else if (unit === 0x22 || unit === 0x5c) step = 2
    else if (unit < 0x80) step = 1
    else if (unit < 0x800) step = 2
    if (step === 4) at += 1
    bytes += step
    if (bytes > left) return null
  }
  return bytes
}

const held_omitted = (held: unknown): boolean =>
  held === undefined || typeof held === 'function' || typeof held === 'symbol'

const props_list = (value: readonly unknown[], left: number): number | null => {
  let bytes = 2
  for (let at = 0; at < value.length; at += 1) {
    const held = value[at]
    const gap = at === 0 ? 0 : 1
    const part = held === undefined ? 4 : props_bytes(held, left - bytes - gap)
    if (part === null || bytes + gap + part > left) return null
    bytes += gap + part
  }
  return bytes > left ? null : bytes
}

const props_table = (value: object, left: number): number | null => {
  let bytes = 2
  let first = true
  for (const key of Object.keys(value)) {
    const key_bytes = json_words(key, left - bytes)
    if (key_bytes === null) return null
    const held = (value as Record<string, unknown>)[key]
    if (held_omitted(held)) continue
    const gap = first ? 0 : 1
    const room = left - bytes - gap - key_bytes - 1
    const held_bytes = props_bytes(held, room)
    if (held_bytes === null || held_bytes > room) return null
    bytes += gap + key_bytes + 1 + held_bytes
    first = false
  }
  return bytes > left ? null : bytes
}

const props_bytes = (value: unknown, left: number): number | null => {
  if (value === null) return 4
  if (value instanceof String) return json_words(String(value), left)
  if (value instanceof Number || value instanceof Boolean) {
    const json = JSON.stringify(value)
    return json === undefined || json.length > left ? null : json.length
  }
  if (typeof value === 'string') return json_words(value, left)
  if (typeof value === 'undefined' || typeof value === 'symbol') return null
  if (typeof value === 'function') return null
  if (typeof value === 'boolean') return value ? 4 : 5
  if (typeof value === 'bigint') return null
  if (typeof value === 'number') {
    const json = JSON.stringify(value)
    return json === undefined || json.length > left ? null : json.length
  }
  if (value instanceof Date) {
    const json = JSON.stringify(value)
    return json === undefined ? null : byte_length(json)
  }
  if (Array.isArray(value)) return props_list(value, left)
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return value.byteLength > left ? null : props_table(value, left)
  }
  return props_table(value, left)
}

function props_valid(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  if ('text' in value || 'richText' in value) return false

  let bytes = Infinity

  try {
    if (props_bytes(value, script_props_bytes_max) === null) return false
    let plain = true
    const json = JSON.stringify(value, (key, held) => {
      if (!words_plain(key) || (typeof held === 'string' && !words_plain(held))) plain = false
      return held
    })
    bytes = new TextEncoder().encode(json).length
    return plain && bytes <= script_props_bytes_max
  } catch {
    return false
  }
}

export function points_keyed(props: Readonly<Record<string, unknown>>) {
  const points = props['points']

  if (!Array.isArray(points) || points.length === 0 || points.length > 62 * 62) return props

  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  const key = (n: number) =>
    points.length <= 62 ? `a${digits[n]}` : `b${digits[Math.floor(n / 62)]}${digits[n % 62]}`
  const keyed = Array.from(points, (point, n) => {
    const { x, y } = (point ?? {}) as { x?: unknown; y?: unknown }
    return [key(n), { id: key(n), index: key(n), x, y }] as const
  })
  assert(keyed.length === points.length, 'every point has its key')
  return { ...props, points: Object.fromEntries(keyed) }
}

const stretch = (value: unknown) => within(value, -script_scale_max, script_scale_max)

function scale_valid(value: unknown): boolean {
  const sides = value as { x?: unknown; y?: unknown } | null
  assert(script_scale_max >= 1, 'a pose may stretch a shape')

  if (value === undefined || typeof value === 'number') return stretch(value)

  if (sides === null || typeof sides !== 'object' || !keys_only(sides, ['x', 'y'])) return false

  return finite(sides.x) && finite(sides.y) && stretch(sides.x) && stretch(sides.y)
}

function pose_valid(value: unknown): value is Pose {
  const pose = value as Pose | null
  assert(script_poses_max <= script_ids_max, 'a script poses no more shapes than it may name')

  if (pose === null || typeof pose !== 'object') return false
  assert(value !== undefined, 'a pose to check is given')

  if (!keys_only(pose, ['id', 'x', 'y', 'rotation', 'scale', 'opacity'])) return false

  const move = { id: pose.id, x: pose.x, y: pose.y, rotation: pose.rotation }
  const placed = change_problem(move) === null
  return placed && scale_valid(pose.scale) && within(pose.opacity, 0, 1)
}

function add_problem(value: unknown): string | null {
  const add = value as ShapeAdd | null

  if (add === null || typeof add !== 'object') return 'A new shape is an object.'
  assert(value !== undefined, 'a shape to add is given')

  if (!keys_only(add, ['type', 'x', 'y', 'w', 'h', 'text'])) {
    return 'A new shape sets only type, x, y, w, h or text.'
  }
  if (!add_types.includes(add.type)) return 'A new shape is geo, text or note.'
  if (!finite(add.x) || !finite(add.y)) return 'A new shape has finite x and y.'
  if (!within(add.w, 1, 1e4) || !within(add.h, 1, 1e4)) return 'A new shape size is 1 to 10000.'
  if (add.text !== undefined && !words(add.text)) {
    return 'A new shape text is at most 2000 plain characters.'
  }
  return null
}

export function script_tone_read(value: unknown): Tone | null {
  const asked = value as Partial<Tone> | null
  assert(script_tone_for_min < script_tone_for_max, 'a tone has a length')

  if (asked === null || typeof asked !== 'object' || Array.isArray(asked)) return null

  if (!keys_only(asked, ['hz', 'at', 'for', 'gain', 'wave'])) return null

  const { hz, at = 0, gain = 0.5, wave = 'sine' } = asked
  const length = asked.for === undefined ? 0.25 : asked.for
  const valid =
    finite(hz) &&
    hz >= script_tone_hz_min &&
    hz <= script_tone_hz_max &&
    within(at, 0, script_tone_at_max) &&
    within(length, script_tone_for_min, script_tone_for_max) &&
    within(gain, 0, 1) &&
    script_waves.includes(wave)
  return valid ? { hz, at, for: length, gain, wave } : null
}

export function script_edit_problem(value: unknown): string | null {
  const asked = value as Partial<ScriptEdit> | null
  assert(script_edit_changes_max <= script_ids_max, 'an edit names a bounded number of shapes')

  if (asked === null || typeof asked !== 'object' || Array.isArray(asked)) {
    return 'The edit is an object.'
  }
  if (!keys_only(asked, ['update', 'remove', 'add'])) {
    return 'The edit sets only update, remove or add.'
  }
  const update = asked.update === undefined ? [] : asked.update
  const remove = asked.remove === undefined ? [] : asked.remove
  const add = asked.add === undefined ? [] : asked.add
  if (!Array.isArray(update)) return 'update is a list of moves.'
  if (!Array.isArray(add)) return 'add is a list of shapes.'
  if (!ids_valid(remove, script_ids_max)) return 'remove is a list of shape ids.'
  const count = update.length + remove.length + add.length
  if (count === 0) return 'The edit names at least one shape.'
  if (count > script_edit_changes_max) {
    return `An edit changes at most ${script_edit_changes_max} shapes.`
  }
  for (const change of Array.from(update)) {
    const reason = change_problem(change)
    if (reason) return reason
  }
  for (const shape of Array.from(add)) {
    const reason = add_problem(shape)
    if (reason) return reason
  }
  const touched = [...Array.from(update).map((c) => (c as { id?: unknown }).id), ...remove]
  if (new Set(touched).size !== touched.length) return 'Each shape is named once.'
  return null
}

export function script_edit_read(value: unknown): ScriptEdit | null {
  if (script_edit_problem(value) !== null) return null
  const asked = value as Partial<ScriptEdit>
  const clean_update = Array.from(asked.update ?? [])
  const clean_remove = Array.from(asked.remove ?? [])
  const clean_add = Array.from(asked.add ?? [])
  const touched = [...clean_update.map((change) => change.id), ...clean_remove]
  assert(touched.length <= script_edit_changes_max, 'an edit is bounded')
  assert(new Set(touched).size === touched.length, 'each shape is named once')
  return { update: clean_update, remove: clean_remove, add: clean_add }
}

function path_points_read(raw: unknown, left: number): SketchPoint[] | null {
  assert(left >= 0 && left <= 4096, 'remaining point budget is bounded')
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > left) return null
  for (const point of raw) {
    if (!finite(point?.x) || !finite(point?.y) || !keys_only(point, ['x', 'y'])) return null
  }
  assert(raw.length >= 2, 'a path has at least two points')
  return Array.from(raw, (point) => ({ x: point.x, y: point.y }))
}

function paths_read(paths: unknown): SketchPaths | null {
  if (!Array.isArray(paths) || paths.length > 64) return null
  let left = 4096
  const read: SketchPath[] = []
  for (const item of paths) {
    if (Array.isArray(item)) {
      const points = path_points_read(item, left)
      if (!points) return null
      left -= points.length
      read.push({ points, color: 'green', width: 'medium' })
      continue
    }
    if (item === null || typeof item !== 'object') return null
    if (!keys_only(item, ['points', 'color', 'width'])) return null
    const entry = item as { points?: unknown; color?: unknown; width?: unknown }
    const color = (entry.color === undefined ? 'green' : entry.color) as SketchPathColor
    const width = (entry.width === undefined ? 'medium' : entry.width) as SketchPathWidth
    if (!sketch_path_colors.includes(color) || !sketch_path_widths.includes(width)) return null
    const points = path_points_read(entry.points, left)
    if (!points) return null
    left -= points.length
    read.push({ points, color, width })
  }
  assert(left >= 0, 'local paths fit the point budget')
  assert(read.length === paths.length, 'every path was parsed')
  return read
}

export function script_request_read(value: unknown): ScriptRequest | null {
  const sent = value as Record<string, unknown> | null
  assert(script_text_length_max >= 200, 'a label fits in the words a script may send')

  if (sent === null || typeof sent !== 'object') return null
  assert(value !== undefined, 'a message to read is given')

  const { kind, ids, id, text, control, value: chosen, call, edit, message, poses } = sent

  if (kind === 'hide' || kind === 'show' || kind === 'grab') {
    return ids_valid(ids, script_ids_max) ? { kind, ids: Array.from(ids) } : null
  }

  if (kind === 'look') {
    const { line } = sent
    const at = line === undefined || (Number.isSafeInteger(line) && within(line, 1, 1e7))
    const read = ids_valid(ids, script_ids_max) && at
    return !read
      ? null
      : line === undefined
        ? { kind, ids: Array.from(ids) }
        : { kind, ids: Array.from(ids), line: line as number }
  }

  if (kind === 'paths') {
    const paths = paths_read(sent.paths)
    return paths && { kind, paths }
  }
  if (kind === 'pose') {
    const listed = Array.isArray(poses) && poses.length <= script_poses_max
    return listed && Array.from(poses).every(pose_valid)
      ? { kind, poses: Array.from(poses) }
      : null
  }

  if (kind === 'label') {
    const valid = ids_valid([id], 1) && (text === null || (words(text) && text.length <= 200))
    return valid ? { kind, id: id as string, text: text as string | null } : null
  }

  if (kind === 'choose') {
    return typeof control === 'string' &&
      typeof chosen === 'string' &&
      control.length <= 40 &&
      chosen.length <= 40
      ? { kind, control, value: chosen }
      : null
  }

  if (kind === 'failed') {
    const bounded = typeof message === 'string' || typeof message === 'number' ||
      typeof message === 'boolean' || message === null || message === undefined
    if (!bounded) return null
    const said = String(message).slice(0, 200).split(unplain).join('')
    return { kind, message: said }
  }

  if (kind === 'hush' || kind === 'end') return { kind }

  if (kind === 'tone') {
    const tone = script_tone_read(sent.tone)
    return tone === null ? null : { kind, tone }
  }

  const read = kind === 'edit' && Number.isSafeInteger(call) ? script_edit_read(edit) : null
  return read === null ? null : { kind: 'edit', call: call as number, edit: read }
}

export type Budget = { readonly tokens: number; readonly at_ms: number }

export function budget_full(now_ms: number): Budget {
  assert(Number.isFinite(now_ms), 'time is a number')
  assert(script_edits_burst_max >= 1, 'a script may make an edit')
  return { tokens: script_edits_burst_max, at_ms: now_ms }
}

export function budget_spend(budget: Budget, now_ms: number): Budget | null {
  assert(Number.isFinite(now_ms), 'time is a number')
  const earned = (Math.max(0, now_ms - budget.at_ms) / 1000) * script_edits_per_second
  const tokens = Math.min(script_edits_burst_max, budget.tokens + earned)
  assert(tokens >= 0 && tokens <= script_edits_burst_max, 'the bucket is bounded')
  return tokens < 1 ? null : { tokens: tokens - 1, at_ms: now_ms }
}

const told = (call: string, ...says: string[]) =>
  [call.padEnd(36) + (says[0] ?? ''), ...says.slice(1).map((line) => ' '.repeat(36) + line)]
    .map((line) => line.trimEnd())
    .join('\n')
const heard = '[{id, type, parent, x, y, w, h,'
const pitch = `hz ${script_tone_hz_min} to ${script_tone_hz_max}`

type Row = { readonly names: readonly string[]; readonly help: string }

export const script_api: readonly Row[] = [
  {
    names: ['on:scene'],
    help: told(
      "board.on('scene', (shapes) => {})",
      `now and on every change: ${heard}`,
      "rotation, text, shown, meta}]. x, y and rotation are those an",
      "edit sets, in the terms of the shape's parent: the page, or the",
      "group it is in. w, h are the shape's own size, before it turns:",
      "a line drawn along its x axis from 0, 0 is w long. meta is the",
      `shape's own, without its script, in at most ${script_meta_bytes_max} bytes: a key`,
      'that does not fit is left out',
    ),
  },
  {
    names: ['on:tap'],
    help: told("board.on('tap', ({id}) => {})", 'a finger tap on a shape (a click with a mouse)'),
  },
  {
    names: ['on:drag', 'grab'],
    help: told(
      'board.grab(ids)',
      'these shapes can be dragged there, in place of those before',
      "board.on('drag', ({id, phase, x, y}) => {})",
      'a finger on one of them, or a mouse: x, y is where,',
      "in the terms of that shape's x, y, its parent's; phase start,",
      'move, end, or cancel when the person pinches or writes instead.',
      'A still press starts and ends at one place, and is a tap as well',
    ),
  },
  {
    names: ['pose'],
    help: told(
      'board.pose([{id, x, y, rotation, scale, opacity}])',
      '',
      'show shapes so, on that screen only, as often as it draws.',
      'Nothing is saved. A pose ends with {id} alone, when the script',
      "stops, and when an edit saves that shape's place. x, y, in its",
      "parent's terms as the scene's are, is the corner a shape turns",
      'about and grows from. scale is a number, or {x, y} to stretch',
      "along the shape's own sides; opacity, 0 to 1, is of what the",
      'drawing shows. A finger finds a shape where and as it is shown',
    ),
  },
  {
    names: ['hide', 'show'],
    help: told('board.hide(ids)  board.show(ids)', 'on that screen only'),
  },
  {
    names: ['label'],
    help: told('board.label(id, text)', 'words under a shape, on that screen only; null clears'),
  },
  {
    names: ['look'],
    help: told(
      'board.look(ids, line)',
      "glide that screen's view to these shapes; with a line, to",
      'that line of the one block of code named, scrolled into sight',
    ),
  },
  {
    names: ['choose'],
    help: told('board.choose(control, value)', 'set a view control on that screen'),
  },
  {
    names: ['edit'],
    help:
      'await board.edit({update: [{id, x, y, rotation, opacity, text, props}], remove: [ids],\n' +
      "                  add: [{type: 'geo'|'text'|'note', x, y, w, h, text}]})\n" +
      told(
        '',
        "props, any of the shape's own as the scene file has them,",
        "over its own: color, w, h, dash, a line's points as a list",
        'of {x, y}. tldraw checks them: one it refuses makes nothing',
      ),
  },
  {
    names: ['tone'],
    help: told(
      'board.tone({hz, at, for, gain, wave})',
      '',
      `one pitch on that screen. ${pitch}; at, seconds`,
      `from now (0); for, seconds long (0.25, at most ${script_tone_for_max});`,
      `gain 0 to 1 (0.5); wave ${script_waves.join(', ')}`,
    ),
  },
  { names: ['hush'], help: told('board.hush()', "silence this script's tones") },
  { names: ['end'], help: told('board.end()', "stop this script, as the person's stop does") },
]
