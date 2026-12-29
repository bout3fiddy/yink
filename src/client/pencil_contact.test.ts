import { expect, test } from 'bun:test'
import { pencil_chat_boundary } from './pencil_contact'

type BoundaryParams = Parameters<typeof pencil_chat_boundary>

function boundary_harness(
  board: { right: number; bottom: number },
  drawer: { offsetWidth: number; offsetHeight: number; rect?: { left: number; top: number } },
) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  let notify: (() => void) | null = null
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(run: () => void) {
        notify = run
      }
      observe() {}
      disconnect() {}
    },
  })
  const heard = new Map<string, (event: unknown) => void>()
  let completed = 0
  const editor = {
    isIn: (state: string) => state === 'draw.drawing',
    complete: () => completed++,
    on: (name: string, run: (event: unknown) => void) => heard.set(name, run),
    off: () => {},
  }
  const board_el = { getBoundingClientRect: () => board }
  const drawer_el = {
    get offsetWidth() {
      return drawer.offsetWidth
    },
    get offsetHeight() {
      return drawer.offsetHeight
    },
    getBoundingClientRect: () => drawer.rect ?? { left: 0, top: 0 },
  }
  const stop = pencil_chat_boundary(
    editor as unknown as BoundaryParams[0],
    drawer_el as unknown as BoundaryParams[1],
    board_el as unknown as BoundaryParams[2],
  )
  const move = (x: number, y: number) =>
    heard.get('before-event')!({
      type: 'pointer',
      isPen: true,
      name: 'pointer_move',
      point: { x, y },
    })
  return {
    move,
    resize: () => notify?.(),
    completed: () => completed,
    cleanup() {
      stop()
      if (prior) Object.defineProperty(globalThis, 'ResizeObserver', prior)
      else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    },
  }
}

// On a phone the open chat is a full-width bottom sheet. Pen samples on the exposed canvas
// above the sheet keep drawing, while samples on the sheet finish the stroke.
test('phone bottom sheet keeps exposed canvas strokes and ends strokes over the sheet', () => {
  // 375x812 board with a half-height sheet (438px tall) still sliding in from the foot.
  const drawer = { offsetWidth: 375, offsetHeight: 438, rect: { left: 0, top: 812 } }
  const run = boundary_harness({ right: 375, bottom: 812 }, drawer)
  try {
    run.move(200, 100)
    run.move(200, 373)
    expect(run.completed()).toBe(0)

    run.move(200, 374)
    expect(run.completed()).toBe(1)

    // Raised to full height, the sheet covers the board; lowered again, the top is exposed.
    drawer.offsetHeight = 812
    run.resize()
    run.move(200, 100)
    expect(run.completed()).toBe(2)

    drawer.offsetHeight = 438
    run.resize()
    run.move(200, 100)
    expect(run.completed()).toBe(2)
  } finally {
    run.cleanup()
  }
})

// On a wide board the right-hand drawer opens with a translate animation. Using layout size
// from the board's edges finds the resting boundary even during the opening slide.
test('wide right-hand drawer uses resting layout edge even while sliding in', () => {
  const drawer = { offsetWidth: 380, offsetHeight: 768, rect: { left: 1024, top: 0 } }
  const run = boundary_harness({ right: 1024, bottom: 768 }, drawer)
  try {
    run.move(643, 300)
    expect(run.completed()).toBe(0)

    run.move(644, 300)
    expect(run.completed()).toBe(1)
  } finally {
    run.cleanup()
  }
})

async function live_pencil_board() {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/board' })
  const raf = (run: (time: number) => void) => setTimeout(() => run(performance.now()), 0)
  const caf = (id: number) => clearTimeout(id)
  const env = { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: raf, cancelAnimationFrame: caf, navigator: win.navigator,
    location: win.location, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    SVGElement: win.SVGElement, HTMLIFrameElement: win.HTMLIFrameElement,
    HTMLVideoElement: win.HTMLVideoElement, HTMLCanvasElement: win.HTMLCanvasElement,
    HTMLMediaElement: win.HTMLMediaElement, PointerEvent: win.PointerEvent, Event: win.Event,
    getComputedStyle: win.getComputedStyle.bind(win), matchMedia: win.matchMedia.bind(win),
    MutationObserver: win.MutationObserver,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } } }
  const prior = Object.keys(env).map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, env)
  Object.assign(win, { requestAnimationFrame: raf, cancelAnimationFrame: caf })
  Object.defineProperty(win.PointerEvent.prototype, 'getCoalescedEvents', {
    configurable: true, value: function (this: Event) { return [this] } })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true } })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768,
      width: 1024, height: 768, toJSON: () => ({}) }) })
  const [t, { act, createElement }, { createRoot }, { Surface }, { pencil_contact_install },
    { pencil_tools }] = await Promise.all([import('tldraw'), import('react'),
    import('react-dom/client'), import('./surface'), import('./pencil_contact'),
    import('./pencil_selection')])
  const page = t.PageRecordType.createId('page')
  const store = t.createTLStore({ schema: t.createTLSchema() })
  store.put([t.PageRecordType.create({ id: page, name: 'Page 1', index: 'a1' as never })])
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let editor: import('tldraw').Editor | null = null
  await act(async () => root.render(createElement(Surface, {
    store, initial_tool: 'draw', visibility: () => 'inherit' as const, tools: pencil_tools,
    onMount: (mounted: import('tldraw').Editor) => {
      editor = mounted; mounted.setCurrentPage(page)
      mounted.updateInstanceState({ isPenMode: true })
      return pencil_contact_install(mounted) } })))
  return { act, win, container, editor: editor!, async done() {
    await act(async () => root.unmount())
    for (const [key, was] of prior) if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
    win.close() } }
}

test('a hovering Pencil after a lost lift does not extend the stroke', async () => {
  const board = await live_pencil_board()
  try {
    const { act, win, container, editor } = board
    const pen = (type: string, x: number, y: number, buttons: number) => {
      const event = new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9,
        pointerType: 'pen', isPrimary: true, button: type === 'pointerup' ? -1 : 0, buttons,
        clientX: x, clientY: y })
      Object.defineProperty(event, 'getCoalescedEvents', { value: () => [event] })
      return event
    }
    const canvas = container.querySelector('.tl-canvas')!
    await act(async () => { canvas.dispatchEvent(pen('pointerdown', 200, 200, 1))
      win.document.body.dispatchEvent(pen('pointermove', 250, 230, 1))
      await new Promise<void>((done) => setTimeout(done, 80)) })
    const drawn = () => editor.getCurrentPageShapes().find((one) => one.type === 'draw')!
    const before = JSON.stringify(drawn().props)
    await act(async () => { win.dispatchEvent(new win.Event('blur'))
      win.document.dispatchEvent(new win.Event('visibilitychange'))
      await new Promise<void>((done) => setTimeout(done, 20)) })
    await act(async () => { win.document.body.dispatchEvent(pen('pointermove', 420, 420, 0))
      await new Promise<void>((done) => setTimeout(done, 60)) })
    expect(JSON.stringify(drawn().props)).toBe(before)
  } finally {
    await board.done()
  }
})
