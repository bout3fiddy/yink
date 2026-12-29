import { expect, test } from 'bun:test'
import { Mat, type TLShape } from 'tldraw'
import { ShapePoses } from './script_poses'

type Held = { id: string; parentId: string; opacity: number; type?: string }

function fixture(held: Held[]) {
  const shapes = held.map((one) => ({
    ...one,
    type: one.type ?? 'geo',
    typeName: 'shape',
    x: 0,
    y: 0,
    rotation: 0,
    props: {},
    meta: {},
  }))
  const editor = {
    getShape: (id: string) => shapes.find((shape) => shape.id === id),
    getShapeAndDescendantIds: (ids: string[]) => new Set(ids),
    getCurrentPageShapesSorted: () => shapes,
    isShapeHidden: () => false,
    getShapePageTransform: () => Mat.Identity(),
    getShapeGeometry: () => ({ bounds: { w: 10, h: 10 } }),
    isPointInShape: (_shape: TLShape, point: { x: number; y: number }) =>
      point.x >= 0 && point.x <= 10 && point.y >= 0 && point.y <= 10,
  }
  const poses = new ShapePoses()
  const shown = (entries: { id: string; x?: number; y?: number; opacity?: number }[]) =>
    poses.set(new Map(entries.map((one) => [one.id, one])))
  return { editor: editor as never, poses, shown }
}

test('a shape shown at no opacity is not found by a finger', () => {
  const { editor, poses, shown } = fixture([
    { id: 'shape:one', parentId: 'page:p', opacity: 1 },
    { id: 'shape:clear', parentId: 'page:p', opacity: 0 },
    { id: 'shape:group', parentId: 'page:p', opacity: 0, type: 'group' },
    { id: 'shape:in', parentId: 'shape:group', opacity: 1 },
  ])
  const one = new Set(['shape:one'])
  const clear = new Set(['shape:clear'])
  const in_group = new Set(['shape:in'])

  expect(poses.at(editor, { x: 5, y: 5 }, 0, one)).toBe('shape:one')
  expect(poses.at(editor, { x: 5, y: 5 }, 0, clear)).toBeNull()
  expect(poses.at(editor, { x: 5, y: 5 }, 0, in_group)).toBeNull()
  expect(poses.opacity(editor, 'shape:in')).toBe(0)

  shown([{ id: 'shape:one', x: 100, y: 100, opacity: 0 }])
  expect(poses.at(editor, { x: 105, y: 105 }, 0, one)).toBeNull()
  expect(poses.at(editor, { x: 5, y: 5 }, 0, one)).toBeNull()
})
