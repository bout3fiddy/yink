import { expect, test } from 'bun:test'
import { Box, toRichText, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { block_scroll_install, block_top_px, block_window_of } from './block_scroll'
class FakeElement extends EventTarget { closest() { return this } }
function setup() {
  const names = ['window', 'document', 'navigator', 'Element', 'HTMLVideoElement']
  const prior = names.map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  const document = new EventTarget()
  const window = Object.assign(new EventTarget(), { parent: null as unknown })
  window.parent = window
  for (const [name, value] of Object.entries({
    window, document, navigator: { maxTouchPoints: 5 }, Element: FakeElement,
    HTMLVideoElement: class {},
  })) define(name, value)
  const container = new FakeElement()
  const id = 'shape:block' as TLShapeId
  const richText = toRichText(Array.from({ length: 60 }, (_, n) => `line ${n}`).join('\n'))
  const shape = {
    id, type: 'text', meta: { block: { language: 'ts', label: 'long.ts', first: 1, rows: 24 } },
    props: { autoSize: true, richText, scale: 1, size: 'm' },
  } as unknown as TLShape
  let util: unknown
  const editor = {
    getContainer: () => container,
    getCurrentPageShapesSorted: () => [shape],
    isShapeOfType: (one: TLShape, type: string) => one.type === type,
    isShapeHidden: () => false,
    getEditingShapeId: () => null,
    screenToPage: (point: object) => point,
    getZoomLevel: () => 1,
    getInstanceState: () => ({ isPenMode: false }),
    getCurrentToolId: () => 'select',
    getSelectedShapeIds: () => [],
    getShapePageBounds: () => new Box(0, 0, 400, 432),
    getShapeUtil: () => util,
    getCurrentTheme: () => ({}), getColorMode: () => 'light',
  } as unknown as Editor
  util = { editor, options: {
    getDefaultDisplayValues: () => ({ fontSize: 18, lineHeight: 1.35 }),
    getCustomDisplayValues: () => ({}),
  } }
  const send = (type: string, y: number, at_ms: number) => {
    const event = new Event(type)
    for (const [key, value] of Object.entries({
      pointerId: 7, pointerType: 'touch', isPrimary: true,
      clientX: 100, clientY: y, timeStamp: at_ms,
    })) Object.defineProperty(event, key, { value })
    Object.defineProperty(event, 'target', { value: container })
    container.dispatchEvent(event)
  }
  const restore = () => {
    for (const [name, was] of prior.reverse()) {
      if (was) Object.defineProperty(globalThis, name, was)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
  return { editor, shape, id, window, document, send, restore }
}
test('focus loss ends a block drag for every page lifecycle event', () => {
  for (const type of ['blur', 'pagehide', 'visibilitychange']) {
    const env = setup()
    const stop = block_scroll_install(env.editor)
    try {
      env.send('pointerdown', 100, 0)
      env.send('pointermove', 20, 100)
      const shown = block_window_of(env.editor, env.shape)!
      const before = block_top_px(env.id, shown)
      expect(before).toBeGreaterThan(0)
      const target = type === 'visibilitychange' ? env.document : env.window
      target.dispatchEvent(new Event(type))
      env.send('pointermove', 0, 1000)
      expect(block_top_px(env.id, shown)).toBe(before)
    } finally {
      stop(); env.restore()
    }
  }
})
