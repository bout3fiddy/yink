// A pen stroke's samples as the canvas library keeps them: each segment's points packed into
// one string, the first at full precision and the rest as small steps from the one before.
// Boards saved before that keep plain lists of points, and both are read here.

import { b64Vecs } from '@tldraw/tlschema'
import { assert } from './assert'

export type InkPoint = { x: number; y: number; z: number }
type Segment = { type?: unknown; path?: unknown; dim?: unknown; points?: unknown } | null

const dim_of = (segment: NonNullable<Segment>) => (segment.dim === 2 ? 2 : 3)

// The samples of one segment, in the stroke's own coordinates.
export function segment_points(segment: Segment): InkPoint[] {
  assert(segment !== undefined, 'a segment was named')
  if (segment === null || typeof segment !== 'object') return []

  if (Array.isArray(segment.points)) return segment.points as InkPoint[]

  if (typeof segment.path !== 'string' || segment.path === '') return []

  return b64Vecs.decodePoints(segment.path, dim_of(segment)) as InkPoint[]
}

// How many samples a segment holds, told from the length of what is stored.
export function segment_points_count(segment: Segment): number {
  assert(segment !== undefined, 'a segment was named')
  if (segment === null || typeof segment !== 'object') return 0

  if (Array.isArray(segment.points)) return segment.points.length

  if (typeof segment.path !== 'string' || segment.path === '') return 0

  const padding = segment.path.endsWith('==') ? 2 : segment.path.endsWith('=') ? 1 : 0
  const bytes = Math.floor((segment.path.length * 3) / 4) - padding
  const [first, step] = dim_of(segment) === 2 ? [8, 4] : [12, 6]
  const count = bytes < first ? 0 : 1 + Math.floor((bytes - first) / step)
  assert(Number.isSafeInteger(count) && count >= 0, 'a count is a whole number')
  return count
}

// One freehand segment holding these samples.
export function segments_free(points: readonly InkPoint[]) {
  assert(points.length > 0, 'a stroke has a sample')
  assert(points.every(point_plain), 'every sample is a finite point')
  const path = b64Vecs.encodePoints(points as InkPoint[])
  assert(path.length > 0, 'the samples are kept')
  return [{ type: 'free' as const, path }]
}

type Inked = { typeName?: unknown; type?: unknown; props?: { segments?: unknown } | null }

const inked = (record: unknown): record is Inked & { props: { segments: Segment[] } } => {
  const r = record as Inked | null
  return (
    !!r &&
    typeof r === 'object' &&
    (r.type === 'draw' || r.type === 'highlight') &&
    !!r.props &&
    Array.isArray(r.props.segments)
  )
}

const point_plain = (point: unknown): point is InkPoint => {
  const p = point as Partial<InkPoint> | null
  return !!p && [p.x, p.y, p.z ?? 0.5].every((n) => typeof n === 'number' && Number.isFinite(n))
}

const packed_base64_pattern =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

// Why a stroke cannot be read back, or null if it can. The tldraw schema checks a packed
// segment's path only as a string, so malformed base64, ragged payloads, and non-finite points
// are refused here.
export function record_ink_problem(record: unknown): string | null {
  assert(record !== undefined, 'a record was named')
  if (!inked(record)) return null

  for (const segment of record.props.segments) {
    if (segment === null || typeof segment !== 'object' || typeof segment.path !== 'string') {
      continue
    }
    if (segment.path === '') continue
    if (!packed_base64_pattern.test(segment.path)) return 'A packed segment is a readable path.'

    const padding = segment.path.endsWith('==') ? 2 : segment.path.endsWith('=') ? 1 : 0
    const bytes = (segment.path.length / 4) * 3 - padding
    const [first, step] = dim_of(segment) === 2 ? [8, 4] : [12, 6]
    if (bytes < first || (bytes - first) % step !== 0) {
      return 'A packed segment is a readable path.'
    }

    try {
      const points = segment_points(segment)
      if (!points.every(point_plain)) return 'A packed segment holds only finite points.'
    } catch {
      return 'A packed segment is a readable path.'
    }
  }

  assert(record.props.segments.length >= 0, 'segments were checked')
  return null
}

// A stroke as an agent reads it: each segment's samples as a plain list of points. Any other
// record is given as it is.
export function record_plain<R>(record: R): R {
  assert(record !== undefined, 'a record was named')
  if (!inked(record)) return record

  const segments = record.props.segments.map((segment) =>
    segment !== null && typeof segment === 'object' && typeof segment.path === 'string'
      ? { type: segment.type, points: segment_points(segment) }
      : segment,
  )
  return { ...record, props: { ...record.props, segments } }
}

// The same stroke as the board keeps it. A segment an agent wrote as points is packed; one that
// is not plainly a list of points is left for the board's own checks to refuse.
export function record_packed<R>(record: R): R {
  assert(record !== undefined, 'a record was named')
  if (!inked(record)) return record

  const segments = record.props.segments.map((segment) => {
    if (segment === null || typeof segment !== 'object' || !Array.isArray(segment.points)) {
      return segment
    }

    if (segment.points.length === 0 || !segment.points.every(point_plain)) return segment

    const points = (segment.points as InkPoint[]).map(({ x, y, z }) => ({ x, y, z: z ?? 0.5 }))
    assert(points.length === segment.points.length, 'every sample is kept')
    return { type: segment.type, path: b64Vecs.encodePoints(points) }
  })
  return { ...record, props: { ...record.props, segments } }
}
