import { expect, test } from 'bun:test'

async function demo_ready() {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/demo.html?board=alerts' })
  const t = await import('tldraw')
  const swaps: [string, PropertyDescriptor | undefined][] = []
  const swap = (values: Record<string, unknown>) => {
    for (const key of Object.keys(values)) {
      swaps.push([key, Object.getOwnPropertyDescriptor(globalThis, key)])
      Object.defineProperty(globalThis, key,
        { configurable: true, writable: true, value: values[key] })
    }
  }
  swap({
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true, pointerEvents: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    navigator: win.navigator, location: win.location, localStorage: win.localStorage,
    sessionStorage: win.sessionStorage, HTMLElement: win.HTMLElement, Element: win.Element,
    Node: win.Node, SVGElement: win.SVGElement, HTMLIFrameElement: win.HTMLIFrameElement,
    HTMLVideoElement: win.HTMLVideoElement, HTMLCanvasElement: win.HTMLCanvasElement,
    HTMLMediaElement: win.HTMLMediaElement, MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win), matchMedia: win.matchMedia.bind(win),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true } })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768, width: 1024,
      height: 768, toJSON: () => ({}) }) })
  const seed = t.createTLStore({ schema: t.createTLSchema() })
  seed.put([t.PageRecordType.create({ id: t.PageRecordType.createId('page'), name: 'Page 1',
    index: 'a1' as never })])
  swap({ fetch: async () => new Response(JSON.stringify({
    format: 'tldraw-sync.demo.1', snapshot: seed.getStoreSnapshot() })) })
  const [{ act, createElement }, { createRoot }, { DemoPage }] =
    await Promise.all([import('react'), import('react-dom/client'), import('./demo_page')])
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(DemoPage, { name: 'alerts' })))
  for (let n = 0; n < 200 && t.tleditors.getMounted()[0] === undefined; n += 1)
    await act(async () => new Promise<void>((end) => setTimeout(end, 5)))
  const editor = t.tleditors.getMounted()[0]
  const canvas = container.querySelector('.tl-canvas')
  expect(editor && canvas).toBeTruthy()
  const restore = async () => {
    await act(async () => root.unmount())
    for (const [key, prior] of swaps) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
  return { win, editor: editor!, canvas: canvas!, act, restore }
}

test('a pinch lost when the window goes ends so the Pencil can draw', async () => {
  const { win, editor, canvas, act, restore } = await demo_ready()
  try {
    await act(async () => {
      const start = new win.Event('touchstart', { bubbles: true, cancelable: true })
      Object.defineProperty(start, 'touches',
        { value: [{ clientX: 200, clientY: 300 }, { clientX: 320, clientY: 300 }] })
      canvas.dispatchEvent(start)
      await new Promise<void>((end) => setTimeout(end, 10))
    })
    expect(editor.inputs.getIsPinching()).toBe(true)
    await act(async () => {
      win.dispatchEvent(new win.Event('blur'))
      win.document.dispatchEvent(new win.Event('visibilitychange'))
      await new Promise<void>((end) => setTimeout(end, 10))
    })
    expect(editor.inputs.getIsPinching()).toBe(false)
  } finally {
    await restore()
  }
})
