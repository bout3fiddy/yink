import { expect, test } from 'bun:test'
import type { Editor, TLShapeId } from 'tldraw'
import { flat_page } from './preview_layers'

const ids = Array.from({ length: 1057 }, (_, index) => ('shape:' + index) as TLShapeId)
function drawing(type = 'text', hidden = false, children = false) {
  return {
    getShape: () => ({ type, parentId: 'page:a' }),
    isShapeHidden: () => hidden,
    getSortedChildIdsForParent: (id: string) =>
      id === 'page:a' ? ids : children ? ['shape:nested'] : [],
  } as unknown as Editor
}

test('one complete flat page may use layers in any record insertion order', () => {
  expect(flat_page(drawing(), ids.slice().reverse())).toBe(true)
})

test('custom rendering, hierarchy, incomplete sets and hidden shapes keep native export', () => {
  for (const type of ['frame', 'group', 'video', 'future']) {
    expect(flat_page(drawing(type), ids)).toBe(false)
  }
  expect(flat_page(drawing('text', true), ids)).toBe(false)
  expect(flat_page(drawing('text', false, true), ids)).toBe(false)
  expect(flat_page(drawing(), ids.slice(1))).toBe(false)
  expect(flat_page(drawing(), ids.slice(1, 3))).toBe(false)
})
