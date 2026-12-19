import { expect, test } from 'bun:test'
import { b64Vecs } from '@tldraw/tlschema'
import {
  record_ink_problem,
  segment_points,
  segment_points_count,
  segments_free,
} from './ink_points'

test('samples survive packing, are counted without unpacking, and old lists still read', () => {
  const points = Array.from({ length: 257 }, (_, i) => ({
    x: i * 1.5,
    y: Math.sin(i / 9) * 40,
    z: 0.5,
  }))
  const [segment] = segments_free(points)
  const read = segment_points(segment!)
  expect(read).toHaveLength(points.length)
  expect(segment_points_count(segment!)).toBe(points.length)

  for (const [index, point] of points.entries()) {
    expect(Math.abs(read[index]!.x - point.x)).toBeLessThan(0.5)
    expect(Math.abs(read[index]!.y - point.y)).toBeLessThan(0.5)
  }

  for (const count of [1, 2, 3, 4]) {
    expect(segment_points_count(segments_free(points.slice(0, count))[0]!)).toBe(count)
  }

  const legacy = { type: 'free', points: points.slice(0, 5) }
  expect(segment_points(legacy)).toEqual(points.slice(0, 5))
  expect(segment_points_count(legacy)).toBe(5)
  expect(segment_points_count(null)).toBe(0)
  expect(segment_points({ type: 'free', path: '' })).toEqual([])
})

test('record_ink_problem refuses malformed, short, ragged, or non-finite packed paths', () => {
  const draw = (segments: unknown[]) => ({ typeName: 'shape', type: 'draw', props: { segments } })
  const highlight = (segments: unknown[]) => ({
    typeName: 'shape',
    type: 'highlight',
    props: { segments },
  })
  const path_2d = b64Vecs.encodePoints(
    [
      { x: 1, y: 2, z: 0.5 },
      { x: 5, y: 8, z: 0.5 },
    ],
    2,
  )

  expect(record_ink_problem(draw(segments_free([{ x: 1, y: 2, z: 0.5 }])))).toBeNull()
  expect(record_ink_problem(draw([{ type: 'free', path: path_2d, dim: 2 }]))).toBeNull()
  expect(record_ink_problem(draw([{ type: 'free', path: '' }]))).toBeNull()
  expect(record_ink_problem({ typeName: 'shape', type: 'geo', props: {} })).toBeNull()

  for (const bad of [
    { type: 'free', path: 'A' },
    { type: 'free', path: 'AAAA\nAAAA\nAAAA\nAAAA' },
    { type: 'free', path: 'AAAA' },
    { type: 'free', path: 'AAAAAAAAAAA=' },
    { type: 'free', path: 'AAAAAAAAAAAAAAAAAA==' },
    { type: 'free', path: '////////////////' },
  ]) {
    expect(record_ink_problem(draw([bad]))).not.toBeNull()
    expect(record_ink_problem(highlight([bad]))).not.toBeNull()
  }
})
