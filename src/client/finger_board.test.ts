import { expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
async function finger_board_page() {
  const win = new Window({ url: 'http://localhost/board' })
  const extra: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id), navigator: win.navigator,
    location: win.location, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
    getComputedStyle: win.getComputedStyle.bind(win), matchMedia: win.matchMedia.bind(win),
    MutationObserver: win.MutationObserver, PointerEvent: win.PointerEvent, Event: win.Event,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  }
  for (const key of ['HTMLElement', 'Element', 'Node', 'SVGElement', 'HTMLIFrameElement',
    'HTMLVideoElement', 'HTMLCanvasElement', 'HTMLMediaElement'] as const) extra[key] = win[key]
  const saved = Object.entries(extra).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const t = await import('tldraw')
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true } })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', { configurable: true,
    value: () => ({ top: 0, left: 0, right: 1024, bottom: 768, width: 1024, height: 768,
      x: 0, y: 0, toJSON: () => ({}) }) })
  Object.defineProperty(win.navigator, 'maxTouchPoints', { configurable: true, value: 1 })
  const store = t.createTLStore({ schema: t.createTLSchema() }), P = t.PageRecordType
  const p = P.create({ id: P.createId('page'), name: 'P', index: 'a1' as never }); store.put([p])
  const [{ Surface }, { finger_board_install }, { pencil_tools }] = await Promise.all([
    import('./surface'), import('./finger_board'), import('./pencil_selection')])
  const container = win.document.createElement('div'); win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(Surface, { store, initial_tool: 'draw',
    visibility: () => 'inherit' as const, tools: pencil_tools,
    onMount: (editor: import('tldraw').Editor) => (editor.setCurrentPage(p.id),
      finger_board_install(editor)) })))
  return { win, act, container, root, editor: t.tleditors.getMounted()[0]!,
    done: async () => {
      await act(async () => root.unmount())
      for (const [key, prior] of saved) prior ? Object.defineProperty(globalThis, key, prior)
        : Reflect.deleteProperty(globalThis, key)
      win.close()
    } }
}
test('a lost finger lift ends its stroke before the next finger draws', async () => {
  const page = await finger_board_page()
  try {
    const { win, act, container, editor } = page
    const event = (name: string, id: number, x: number, y: number) => new win.PointerEvent(name, {
      bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: true,
      button: 0, buttons: 1, clientX: x, clientY: y })
    const down = (id: number, x: number, y: number) => container.querySelector('.tl-canvas')!
      .dispatchEvent(event('pointerdown', id, x, y))
    const move = (id: number, x: number, y: number) => win.document.body.dispatchEvent(
      event('pointermove', id, x, y))
    const stroke = async (id: number, x: number, y: number, press: boolean) => act(async () => {
      if (press) down(id, x, y)
      await new Promise<void>((done) => setTimeout(done, 20))
      move(id, x + 40, y + 30)
      await new Promise<void>((done) => setTimeout(done, 40))
    })
    const draws = () => editor.getCurrentPageShapes().filter((shape) => shape.type === 'draw')
    const done = (index: number) => (draws()[index]!.props as { isComplete: boolean }).isComplete
    await stroke(1, 200, 200, true)
    expect(draws().length).toBe(1)
    await act(async () => { win.dispatchEvent(new win.Event('blur')) })
    await stroke(2, 520, 560, true)
    expect(draws().length).toBe(2)
    expect(done(0)).toBe(true)
    await stroke(3, 300, 300, true)
    await act(async () => { down(4, 700, 200) })
    await stroke(4, 700, 200, false)
    expect(draws().length).toBe(4)
    expect(done(2)).toBe(true)
  } finally { await page.done() }
})

test('a Pencil stroke interrupted by blur completes on reset', async () => {
  const page = await finger_board_page()
  try {
    const { win, act, container, editor } = page
    editor.updateInstanceState({ isPenMode: true })
    const pen = (type: string, x: number, y: number, buttons: number) => {
      const event = new win.PointerEvent(type, { bubbles: true, cancelable: true,
        pointerId: 9, pointerType: 'pen', isPrimary: true,
        button: type === 'pointerup' ? -1 : 0, buttons, clientX: x, clientY: y })
      Object.defineProperty(event, 'getCoalescedEvents', { value: () => [event] })
      return event
    }
    const canvas = container.querySelector('.tl-canvas')!
    await act(async () => {
      canvas.dispatchEvent(pen('pointerdown', 200, 200, 1))
      win.document.body.dispatchEvent(pen('pointermove', 250, 230, 1))
      await new Promise<void>((done) => setTimeout(done, 60))
    })
    expect(editor.isIn('draw.drawing')).toBe(true)
    await act(async () => {
      win.dispatchEvent(new win.Event('blur'))
      await new Promise<void>((done) => setTimeout(done, 20))
    })
    const stroke = editor.getCurrentPageShapes().find((shape) => shape.type === 'draw')!
    expect((stroke.props as { isComplete: boolean }).isComplete).toBe(true)
  } finally {
    await page.done()
  }
})

test('a hovering Pencil after blur does not continue a select drag', async () => {
  const page = await finger_board_page()
  try {
    const { win, act, container, editor } = page
    editor.setCurrentTool('select')
    editor.updateInstanceState({ isPenMode: true })
    editor.createShape({ type: 'geo', x: 200, y: 200,
      props: { w: 120, h: 120, fill: 'solid' } })
    const id = editor.getCurrentPageShapes()[0]!.id
    editor.select(id)
    const pen = (type: string, x: number, buttons: number) => {
      const event = new win.PointerEvent(type, { bubbles: true, cancelable: true,
        pointerId: 9, pointerType: 'pen', isPrimary: true,
        button: 0, buttons, clientX: x, clientY: 250 })
      Object.defineProperty(event, 'getCoalescedEvents', { value: () => [event] })
      return event
    }
    const canvas = container.querySelector('.tl-canvas')!
    await act(async () => {
      canvas.dispatchEvent(pen('pointerdown', 250, 1))
      await new Promise<void>((done) => setTimeout(done, 30))
      win.document.body.dispatchEvent(pen('pointermove', 300, 1))
      await new Promise<void>((done) => setTimeout(done, 50))
    })
    expect(editor.isIn('select.translating')).toBe(true)
    await act(async () => {
      win.dispatchEvent(new win.Event('blur'))
      win.document.dispatchEvent(new win.Event('visibilitychange'))
      await new Promise<void>((done) => setTimeout(done, 30))
    })
    const before = editor.getShape(id)!.x
    await act(async () => {
      win.document.body.dispatchEvent(pen('pointermove', 450, 0))
      await new Promise<void>((done) => setTimeout(done, 50))
    })
    expect(editor.getShape(id)!.x).toBe(before)
  } finally {
    await page.done()
  }
})
