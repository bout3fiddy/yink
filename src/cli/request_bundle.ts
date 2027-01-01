import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { area_valid, render_ids_count_max, render_route } from '../shared/board_render'
import { board_query } from '../shared/board_session'
import { segment_points } from '../shared/ink_points'
import { native_route_scene } from '../shared/native_scene'
import { png_size } from '../shared/png'
import { takes_held_max, takes_named, type LassoStroke } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { HostRequest } from './agent_host_core'
import { api_request } from './board_client'
import { box_of, place_in_page, shape_words, type SceneRecord } from './board_context'
import { data_directory } from './board_process'
import type { Box } from './board_map'
import { output_directory, output_directory_root, output_native_folders } from './commands'
import { file_forced, folder_forced, folder_make } from './context_files'
import { outputs_prune } from './native_commands'
import { binding_headers } from './whiteboard_scope'

export const bundle_shapes_max = render_ids_count_max
export const bundle_chars_max = 10_000
const bundle_fetch_ms = 2500
const heard_wait_ms = 12_000
const heard_look_ms = 400
const bundle_render_ms = 2500
const words_chars_max = 60
const style_keys = ['geo', 'color', 'fill', 'dash', 'size', 'font'] as const

export type BundlePhrase = {
  readonly n?: number
  readonly start_ms?: number
  readonly end_ms?: number
  readonly ids?: readonly string[]
  readonly text?: string
  readonly lasso?: readonly LassoStroke[]
  readonly state?: string
}

export type BundleTake = {
  readonly id: string
  readonly page?: string
  readonly seconds?: number
  readonly phrases: readonly BundlePhrase[]
  readonly shapes?: readonly SceneRecord[]
  readonly phrases_omitted?: number
  readonly read_with?: string
}

export type BundleInput = {
  readonly takes: readonly BundleTake[]
  readonly base_sequence?: number
  readonly hashes?: Readonly<Record<string, string>>
  readonly scene_records?: readonly SceneRecord[]
  readonly rendered_boxes?: ReadonlyMap<string, Box>
  readonly png_path?: string | null
}

const is_shape = (value: unknown): value is SceneRecord =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as SceneRecord).id === 'string' &&
  (value as SceneRecord).id.startsWith('shape:')

const rounded = (n: number) => Math.round(n)

function text_cut_units(text: string, max: number): string {
  assert(max >= 0, 'a cut keeps at least zero units')
  if (text.length <= max) return text

  let out = ''
  let units = 0
  for (const char of text) {
    if (units + char.length > max) break
    out += char
    units += char.length
  }
  assert(out.length <= max, 'a cut fits its units')
  return out
}

function draw_pressure(shape: SceneRecord): number | null {
  if (shape.type !== 'draw') return null

  const segments = Array.isArray(shape.props?.segments) ? shape.props.segments : []
  const zs: number[] = []

  for (const segment of segments.slice(0, 64) as Array<object | null>) {
    for (const pt of segment_points(segment)) {
      if (Number.isFinite(pt.z)) zs.push(pt.z)
      if (zs.length >= 256) break
    }
    if (zs.length >= 256) break
  }

  if (zs.length === 0) return null

  zs.sort((a, b) => a - b)
  return Math.round(zs[Math.floor(zs.length / 2)]! * 100) / 100
}

function relative_geom(shape: SceneRecord): string {
  const parent = shape.parentId ?? 'unknown'
  const known =
    typeof shape.x === 'number' &&
    Number.isFinite(shape.x) &&
    typeof shape.y === 'number' &&
    Number.isFinite(shape.y)
  return `relative-to=${parent}${known ? ` at=${rounded(shape.x!)},${rounded(shape.y!)}` : ''}`
}

export function shape_summary_line(
  shape: SceneRecord,
  by_id: Map<string, SceneRecord>,
  hash?: string,
  rendered?: Box,
): string {
  assert(shape.id.startsWith('shape:'), 'a summarized shape has a shape id')
  const props = shape.props ?? {}
  const at = place_in_page(shape, by_id)
  const box = rendered ?? (at === null ? null : box_of(shape, by_id))
  const geom =
    box !== null
      ? `box=${rounded(box.x)},${rounded(box.y)} ${rounded(box.w)}x${rounded(box.h)} ` +
        `c=${rounded(box.x + box.w / 2)},${rounded(box.y + box.h / 2)}` +
        (at !== null && (rounded(at.x) !== rounded(box.x) || rounded(at.y) !== rounded(box.y))
          ? ` at=${rounded(at.x)},${rounded(at.y)}`
          : '')
      : at !== null
        ? `at=${rounded(at.x)},${rounded(at.y)}`
        : relative_geom(shape)
  const look = style_keys.flatMap((key) => (typeof props[key] === 'string' ? [props[key]] : []))
  const scale = typeof props.scale === 'number' && Number.isFinite(props.scale) ? props.scale : null
  if (scale !== null && Math.abs(scale - 1) > 0.005) look.push(`scale=${scale.toFixed(2)}`)
  const z = draw_pressure(shape)
  if (z !== null && Math.abs(z - 0.5) > 0.02) look.push(`z=${z}`)
  const words = shape_words(shape)
  const said =
    words === null
      ? ''
      : ` "${text_cut_units(words, words_chars_max)}${words.length > words_chars_max ? '…' : ''}"`
  const hashed = hash === undefined ? '' : ` #${hash}`
  const styled = look.length === 0 ? '' : ` ${look.join(' ')}`
  return `- ${shape.id} ${shape.type ?? 'shape'} ${geom}${styled}${said}${hashed}`
}

function bounded_text(lines: readonly string[], take = false): string {
  const joined = lines.join('\n')
  if (joined.length <= bundle_chars_max) return joined

  const note = take
    ? '\n… (truncated, use whiteboard-take for full phrases and strokes)'
    : '\n… (selection truncated, see selected_shapes)'
  return text_cut_units(joined, bundle_chars_max - note.length) + note
}

export function selection_bundle_format(selected_shapes: unknown): string | null {
  if (!Array.isArray(selected_shapes)) return null

  const shapes = selected_shapes.filter(is_shape)
  if (shapes.length === 0) return null

  const by_id = new Map(shapes.map((shape) => [shape.id, shape]))
  const shown = shapes.slice(0, bundle_shapes_max)
  const more = shapes.length - shown.length
  const partial = shown.some((shape) => place_in_page(shape, by_id) === null)
  const geometry = partial
    ? 'relative-to entries are in that parent; no board read performed'
    : 'page coordinates; no board read performed'
  const lines = [
    `Pre-computed geometry of selected_shapes (${geometry}):`,
    ...shown.map((shape) => shape_summary_line(shape, by_id)),
    ...(more > 0 ? [`… and ${more} more selected shapes in the JSON above.`] : []),
  ]
  assert(lines.length >= 2, 'a selection bundle lists at least one shape')
  return bounded_text(lines)
}

function phrase_line(phrase: BundlePhrase): string {
  const start = typeof phrase.start_ms === 'number' ? (phrase.start_ms / 1000).toFixed(1) : '?'
  const end = typeof phrase.end_ms === 'number' ? (phrase.end_ms / 1000).toFixed(1) : '?'
  const raw = typeof phrase.text === 'string' ? phrase.text.trim() : ''
  const empty = phrase.state === 'unheard'
    ? '(not heard)'
    : phrase.state === 'open' || phrase.state === 'closed'
      ? '(not yet heard)'
      : '(silent)'
  const said = raw === '' ? empty : `"${raw}"`
  const ids = Array.isArray(phrase.ids) ? phrase.ids.filter((id) => typeof id === 'string') : []
  const drew = ids.length === 0 ? '' : ` -> ${ids.join(', ')}`
  const line = `  [${start}-${end}s] ${said}${drew}`
  if (!phrase.lasso?.length) return line

  const strokes = phrase.lasso.map(({ points, hits, crossed }, i) => {
    const targets = hits.map((index) => ids[index])
    const touch = crossed ? ` crossed ${targets.slice(0, crossed).join(' → ')}` : ''
    const group = targets.slice(crossed)
    const ring = group.length ? ` circled {${group.join(', ')}}` : ''
    const path = points.map(([x, y]) => `${x},${y}`).join(' ')
    return `    ${i + 1}.${touch}${ring || (touch ? '' : ' empty')} | ${path}`
  })
  return [line, '  Lasso in stroke order (page x,y):', ...strokes].join('\n')
}

function ordered_take_ids(takes: readonly BundleTake[]): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  for (const take of takes) {
    for (const phrase of take.phrases) {
      for (const id of phrase.ids ?? []) {
        if (typeof id === 'string' && id.startsWith('shape:') && !seen.has(id)) {
          seen.add(id)
          ids.push(id)
        }
      }
    }
    for (const shape of take.shapes ?? []) {
      if (is_shape(shape) && !seen.has(shape.id)) {
        seen.add(shape.id)
        ids.push(shape.id)
      }
    }
  }
  return ids
}

export function take_bundle_format(input: BundleInput): string | null {
  if (input.takes.length === 0) return null

  const by_id = new Map<string, SceneRecord>()
  for (const record of input.scene_records ?? []) by_id.set(record.id, record)
  for (const take of input.takes) {
    for (const shape of take.shapes ?? []) {
      if (!by_id.has(shape.id)) by_id.set(shape.id, shape)
    }
  }
  const lines = [
    'Pre-hydrated take bundle (use directly unless truncated, no scene or render needed):',
  ]
  if (typeof input.base_sequence === 'number') lines.push(`base_sequence: ${input.base_sequence}`)
  if (input.png_path) lines.push(`rendered_png: ${input.png_path} (open directly to inspect)`)

  for (const take of input.takes.slice(0, takes_held_max)) {
    const page = take.page ? `page ${take.page}` : 'page unknown'
    const secs = typeof take.seconds === 'number' ? `, ${take.seconds.toFixed(1)}s` : ''
    lines.push(`Take ${take.id} (${page}${secs}):`)
    lines.push(...take.phrases.slice(0, 64).map(phrase_line))
    const more = take.phrases.length - 64
    const listener_omitted =
      typeof take.phrases_omitted === 'number' &&
      Number.isSafeInteger(take.phrases_omitted) &&
      take.phrases_omitted > 0
        ? take.phrases_omitted
        : 0
    const missing = Math.max(more, 0) + listener_omitted
    if (missing > 0) lines.push(`  … and ${missing} more (use whiteboard-take for full phrases)`)
    if (typeof take.read_with === 'string' && take.read_with !== '') {
      lines.push(`  read the whole take with: ${take.read_with}`)
    }
  }

  const all_ids = ordered_take_ids(input.takes)
  const kept = all_ids.slice(0, bundle_shapes_max)
  const shape_lines = kept.flatMap((id) => {
    const shape = by_id.get(id)
    if (!shape) return [`- ${id} (no longer on the board)`]
    return [shape_summary_line(shape, by_id, input.hashes?.[id], input.rendered_boxes?.get(id))]
  })
  if (shape_lines.length > 0) {
    lines.push(`Shapes referenced by take(s) (${kept.length}/${all_ids.length}):`, ...shape_lines)
  }
  return bounded_text(lines, true)
}

export const request_takes = (request: HostRequest): string[] => takes_named(request.text)

function inline_takes(request: HostRequest): BundleTake[] {
  const raw = Array.isArray(request.takes)
    ? request.takes
    : request.take !== undefined
      ? [request.take]
      : []
  return raw.filter(
    (item): item is BundleTake =>
      item !== null &&
      typeof item === 'object' &&
      typeof (item as BundleTake).id === 'string' &&
      Array.isArray((item as BundleTake).phrases),
  )
}

type RenderResult = { png_path: string; boxes: Map<string, Box> }

function render_boxes_of(shapes: unknown): Map<string, Box> {
  const boxes = new Map<string, Box>()
  if (!Array.isArray(shapes)) return boxes

  for (const item of shapes) {
    const s = item as { id?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown } | null
    if (
      s &&
      typeof s.id === 'string' &&
      typeof s.x === 'number' &&
      typeof s.y === 'number' &&
      typeof s.w === 'number' &&
      typeof s.h === 'number' &&
      [s.x, s.y, s.w, s.h].every(Number.isFinite)
    ) {
      boxes.set(s.id, { x: s.x, y: s.y, w: s.w, h: s.h })
    }
  }
  return boxes
}

async function render_if_open(
  port: number,
  binding: Binding,
  ids: readonly string[],
  output_root?: string,
): Promise<RenderResult | null> {
  if (ids.length === 0) return null

  const route = `${whiteboard_path}${render_route}?${board_query(binding.session)}`
  const ask = JSON.stringify({ shapes: ids.slice(0, bundle_shapes_max) })
  const answer = await api_request(
    port,
    route,
    ask,
    binding_headers(binding),
    AbortSignal.timeout(bundle_render_ms),
  )
  if (answer.kind !== 'answer' || answer.status !== 200) return null

  const { session, bounds, width, height, shapes } = answer.body
  const png = typeof answer.body.png === 'string' ? Buffer.from(answer.body.png, 'base64') : null
  const size = png && png_size(png)
  if (
    session !== binding.session ||
    size === null ||
    size.width_px !== width ||
    size.height_px !== height ||
    !area_valid(bounds)
  ) {
    return null
  }

  const root = output_root ?? output_directory_root
  const board = output_directory(binding.session, root)
  const name = `bundle-${Date.now()}-${process.pid}.png`
  folder_make(output_native_folders(binding.session, root), (held) => {
    const partial = path.join(held, `${name}.${process.pid}.partial`)
    fs.rmSync(partial, { force: true })
    fs.writeFileSync(partial, png!, { mode: 0o600, flag: 'wx' })
    file_forced(partial)
    fs.renameSync(partial, path.join(held, name))
    try {
      folder_forced(held)
    } catch {}
  })
  const png_path = path.join(board, 'native', name)
  outputs_prune(png_path, Date.now(), path.join(data_directory(), 'agents'))
  return { png_path, boxes: render_boxes_of(shapes) }
}

const take_hearing = (take: BundleTake) =>
  take.phrases.some((phrase) => phrase.state === 'open' || phrase.state === 'closed')

async function fetch_take_heard(port: number, binding: Binding, id: string) {
  const until = performance.now() + heard_wait_ms
  let take = await fetch_take(port, binding, id)
  while (take !== null && take_hearing(take) && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, heard_look_ms))
    take = (await fetch_take(port, binding, id)) ?? take
  }
  return take
}

async function fetch_take(port: number, binding: Binding, id: string): Promise<BundleTake | null> {
  const route = `${whiteboard_path}take/read?${board_query(binding.session)}&take=${id}`
  const answer = await api_request(
    port,
    route,
    null,
    binding_headers(binding),
    AbortSignal.timeout(bundle_fetch_ms),
  )
  if (answer.kind !== 'answer' || answer.status !== 200 || answer.body.id !== id) return null
  if (!Array.isArray(answer.body.phrases)) return null
  return answer.body as unknown as BundleTake
}

async function fetch_scene(port: number, binding: Binding) {
  const route = `${whiteboard_path}${native_route_scene}?${board_query(binding.session)}`
  const answer = await api_request(
    port,
    route,
    null,
    binding_headers(binding),
    AbortSignal.timeout(bundle_fetch_ms),
  )
  if (answer.kind !== 'answer' || answer.status !== 200) return null

  const { records, hashes, base_sequence } = answer.body as Record<string, unknown>
  if (!Array.isArray(records) || typeof base_sequence !== 'number') return null

  const hashed = (typeof hashes === 'object' && hashes !== null ? hashes : {}) as Record<
    string,
    string
  >
  return { records: records as SceneRecord[], hashes: hashed, base_sequence }
}

export async function take_bundle_fetch(
  request: HostRequest,
  port: number,
  binding: Binding,
  output_root?: string,
): Promise<string | null> {
  const ids = request_takes(request)
  if (ids.length === 0) return null

  try {
    const fetched_takes = await Promise.all(ids.map((id) => fetch_take_heard(port, binding, id)))
    const scene = await fetch_scene(port, binding)
    const inline = inline_takes(request)
    const usable = ids.flatMap((id, place): BundleTake[] => {
      const fetched = fetched_takes[place]
      if (fetched != null) return [fetched]
      const carried = inline.find((take) => take.id === id)
      return carried === undefined ? [] : [carried]
    })
    if (usable.length === 0) return null

    const known = new Set((scene?.records ?? []).filter(is_shape).map((record) => record.id))
    const shape_ids = ordered_take_ids(usable)
      .filter((id) => known.size === 0 || known.has(id))
      .slice(0, bundle_shapes_max)
    const rendered = await render_if_open(port, binding, shape_ids, output_root).catch(() => null)
    return take_bundle_format({
      takes: usable,
      base_sequence: scene?.base_sequence,
      hashes: scene?.hashes,
      scene_records: scene?.records,
      rendered_boxes: rendered?.boxes,
      png_path: rendered?.png_path,
    })
  } catch {
    return take_bundle_format({ takes: inline_takes(request) })
  }
}
