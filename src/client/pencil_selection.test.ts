import { expect, test } from 'bun:test'
async function eraser_board() {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/board' })
  const raf = (run: (n: number) => void) => setTimeout(() => run(performance.now()), 0)
  const env: Record<string, unknown> = { window: win, document: win.document,
    IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: raf,
    cancelAnimationFrame: clearTimeout, navigator: win.navigator, location: win.location,
    getComputedStyle: win.getComputedStyle.bind(win), matchMedia: win.matchMedia.bind(win),
    PointerEvent: win.PointerEvent, Event: win.Event, MutationObserver: win.MutationObserver,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } } }
  for (const key of ['HTMLElement', 'Element', 'Node', 'SVGElement', 'HTMLIFrameElement',
    'HTMLVideoElement', 'HTMLCanvasElement', 'HTMLMediaElement'] as const) env[key] = win[key]
  const prior = Object.keys(env).map((k) =>
    [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const)
  Object.assign(globalThis, env)
  Object.assign(win, { requestAnimationFrame: raf, cancelAnimationFrame: clearTimeout })
  Object.defineProperty(win.PointerEvent.prototype, 'getCoalescedEvents', {
    configurable: true, value: function (this: Event) { return [this] } })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true } })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768,
      width: 1024, height: 768, toJSON: () => ({}) }) })
  const [t, { act, createElement }, { createRoot }, { Surface }, { pencil_tools }] =
    await Promise.all([import('tldraw'), import('react'), import('react-dom/client'),
      import('./surface'), import('./pencil_selection')])
  const page = t.PageRecordType.createId('page')
  const store = t.createTLStore({ schema: t.createTLSchema() })
  store.put([t.PageRecordType.create({ id: page, name: 'Page 1', index: 'a1' as never })])
  const container = win.document.createElement('div'); win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let editor: import('tldraw').Editor | null = null
  await act(async () => root.render(createElement(Surface, {
    store, initial_tool: 'draw', visibility: () => 'inherit' as const, tools: pencil_tools,
    onMount: (mounted: import('tldraw').Editor) => {
      editor = mounted; mounted.setCurrentPage(page)
      mounted.updateInstanceState({ isPenMode: true })
    } })))
  return { act, win, container, editor: editor!, async done() {
    await act(async () => root.unmount())
    for (const [key, was] of prior) if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
    win.close() } }
}
function pen(win: any, type: string, id: number, x: number, y: number, buttons: number) {
  const event = new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id,
    pointerType: 'pen', isPrimary: true, button: 0, buttons, clientX: x, clientY: y })
  Object.defineProperty(event, 'getCoalescedEvents', { value: () => [event] })
  return event
}
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
test('an interrupted eraser press does not erase a shape on the next drag', async () => {
  const board = await eraser_board()
  try {
    const { act, win, container, editor } = board
    const canvas = container.querySelector('.tl-canvas')!
    let first: import('tldraw').TLShapeId | null = null
    await act(async () => {
      editor.createShape({ type: 'geo', x: 200, y: 200, props: { w: 120, h: 120, fill: 'solid' } })
      editor.createShape({ type: 'geo', x: 600, y: 200, props: { w: 120, h: 120, fill: 'solid' } })
      first = editor.getCurrentPageShapes()[0]!.id
      editor.setCurrentTool('eraser')
      await wait(30)
      canvas.dispatchEvent(pen(win, 'pointerdown', 9, 250, 250, 1)); await wait(30)
      win.dispatchEvent(new win.Event('blur'))
      win.document.dispatchEvent(new win.Event('visibilitychange'))
      await wait(30)
    })
    await act(async () => {
      canvas.dispatchEvent(pen(win, 'pointerdown', 10, 500, 450, 1)); await wait(30)
      win.document.body.dispatchEvent(pen(win, 'pointermove', 10, 660, 260, 1)); await wait(30)
      canvas.dispatchEvent(pen(win, 'pointerup', 10, 660, 260, 0)); await wait(40)
    })
    expect(editor.getCurrentPageShapes().map((shape) => shape.id)).toEqual([first!])
  } finally {
    await board.done()
  }
})
