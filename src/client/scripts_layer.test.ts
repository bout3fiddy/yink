import { expect, test } from 'bun:test'
import type { Editor, TLShape } from 'tldraw'
import type { BoardScripts, ScriptState, Standing } from './board_scripts'
import { layer_read } from './scripts_layer'

function script_fixture(
  offset_x: number,
  states: [string, ScriptState][],
  standing: [string, Standing][] = [],
) {
  const shape = {
    id: 'shape:button',
    parentId: 'page:page',
    x: 0,
    y: 0,
    rotation: 0,
  } as unknown as TLShape
  const editor = {
    getShape: (id: string) => (id === shape.id ? shape : undefined),
    isShapeHidden: () => true,
    getViewportScreenBounds: () => ({ w: 800, h: 600 }),
    getCurrentToolId: () => 'select',
    getInstanceState: () => ({ isPenMode: false }),
    getZoomLevel: () => 1,
    pageToViewport: ({ x, y }: { x: number; y: number }) => ({ x: x + offset_x, y }),
  } as unknown as Editor
  const held = <T,>(value: T) => ({ get: () => value })
  const store = {
    states: held(new Map(states)),
    labels: held(new Map<string, string>()),
    standing: held(new Map(standing)),
    poses: {
      box: () => ({ minX: 0, maxY: 40, w: 80, h: 40, center: { x: 40, y: 20 } }),
      moved: () => new Set<string>(),
    },
  } as unknown as BoardScripts
  return { editor, store }
}

test('a running script whose hidden shape pans off-screen keeps a clamped stop marker', () => {
  const { editor, store } = script_fixture(1000, [['shape:button', 'running']])
  const layer = layer_read(editor, store)
  expect(layer.markers).toEqual([
    { id: 'shape:button', state: 'running', at: { x: 768, y: 20 }, unseen: true },
  ])
})

test('on-screen hidden scripts keep standing stops and off-screen going drops them', () => {
  const on_screen = script_fixture(100, [['shape:button', 'running']])
  const shown = layer_read(on_screen.editor, on_screen.store)
  expect(shown.markers).toHaveLength(1)
  expect(shown.markers[0]?.unseen).toBeUndefined()
  expect(shown.markers[0]?.stood).toBeDefined()

  const going = script_fixture(1000, [], [['shape:button', { said: '', phase: 'going' }]])
  expect(layer_read(going.editor, going.store).markers).toEqual([])
})
