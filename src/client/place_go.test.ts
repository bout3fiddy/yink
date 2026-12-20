import { expect, test } from 'bun:test'
import { Box, type Editor, type TLPageId, type TLShape } from 'tldraw'
import { shapes_page } from './page_in_front'
import { place_go, place_reachable } from './place_go'

type StubShape = { readonly id: string; readonly page: TLPageId; readonly hidden?: boolean }

function editor_stub(initial: TLPageId, shapes: readonly StubShape[]) {
  let current = initial
  const by_id = new Map(shapes.map((shape) => [shape.id, shape]))
  const editor = {
    getShape: (id: string) => by_id.get(id) as unknown as TLShape | undefined,
    getAncestorPageId: (shape: StubShape) => shape.page,
    getCurrentPageId: () => current,
    setCurrentPage: (page: TLPageId) => {
      current = page
    },
    isShapeHidden: (shape: StubShape) => shape.hidden === true,
    isShapeOfType: () => false,
    getShapePageBounds: () => new Box(0, 0, 40, 20),
    getViewportScreenBounds: () => ({ w: 800, h: 600 }),
    getCameraOptions: () => ({ zoomSteps: [0.05, 1] }),
    getBaseZoom: () => 1,
    setCameraOptions() {},
    setCamera() {},
    getCamera: () => ({ x: 0, y: 0, z: 1 }),
  } as unknown as Editor
  return { editor, current: () => current }
}

test('a hidden shape on another page is unreachable and leaves the current page alone', () => {
  const { editor, current } = editor_stub('page:notes' as TLPageId, [
    { id: 'shape:old', page: 'page:archive' as TLPageId, hidden: true },
  ])
  const place = { ids: ['shape:old'] }

  expect(shapes_page(editor, place.ids)).toBeNull()
  expect(place_reachable(editor, place)).toBe(false)
  expect(place_go(editor, place)).toBe(false)
  expect(current()).toBe('page:notes' as TLPageId)
})

test('a place with both hidden and shown shapes on another page still resolves that page', () => {
  const other = 'page:archive' as TLPageId
  const { editor, current } = editor_stub('page:notes' as TLPageId, [
    { id: 'shape:old', page: other, hidden: true },
    { id: 'shape:live', page: other, hidden: false },
    { id: 'shape:elsewhere', page: 'page:notes' as TLPageId, hidden: false },
  ])

  expect(shapes_page(editor, ['shape:old', 'shape:live'])).toBe(other)
  expect(place_reachable(editor, { ids: ['shape:old', 'shape:live'] })).toBe(true)
  expect(shapes_page(editor, ['shape:live', 'shape:elsewhere'])).toBeNull()
  expect(shapes_page(editor, ['shape:missing', 'shape:live'])).toBeNull()
  expect(current()).toBe('page:notes' as TLPageId)
})
