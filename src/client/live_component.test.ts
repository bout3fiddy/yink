import { expect, test } from 'bun:test'

const source = Array.from({ length: 40 }, (_, n) => `const plant${n} = ${n};\n`).join('')
async function guest_board() {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Surface } = await import('./surface')
  const { createTLSchema, createTLStore, PageRecordType, toRichText } = await import('tldraw')
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/board' })
  const extra: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    navigator: win.navigator, location: win.location, HTMLElement: win.HTMLElement,
    Element: win.Element, Node: win.Node, SVGElement: win.SVGElement,
    HTMLIFrameElement: win.HTMLIFrameElement, getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: win.matchMedia.bind(win),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  }
  const saved = Object.entries(extra).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true,
  } })
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768,
      width: 1024, height: 768, toJSON: () => ({}) }),
  })
  const store = createTLStore({ schema: createTLSchema() })
  const page = PageRecordType.create({ id: PageRecordType.createId('page'),
    name: 'Page 1', index: 'a1' as never })
  store.put([page])
  const container = win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(Surface, {
    store, visibility: () => 'inherit' as const,
    onMount: (editor: import('tldraw').Editor) => {
      editor.setCurrentPage(page.id)
      editor.createShape({ type: 'geo', x: 20, y: 20,
        props: { w: 560, h: 420, richText: toRichText('Greenhouse.tsx') },
        meta: { live: { name: 'Greenhouse.tsx', source } } })
    },
  })))
  await act(async () => {
    for (let n = 0; n < 30; n += 1) await Promise.resolve()
    for (let n = 0; n < 8; n += 1) await new Promise((done) => setTimeout(done, 5))
  })
  return {
    container,
    async done() {
      await act(async () => root.unmount())
      for (const [key, prior] of saved) {
        if (prior) Object.defineProperty(globalThis, key, prior)
        else Reflect.deleteProperty(globalThis, key)
      }
      win.close()
    },
  }
}

test('a guest can reach every line of a live component’s read-only source', async () => {
  const board = await guest_board()
  try {
    const pre = board.container.querySelector('.live-component pre') as HTMLElement | null
    expect(pre).not.toBeNull()
    const reachable = pre!.matches('[data-live-control]') ||
      pre!.closest('[data-live-control]') !== null ||
      ['all', 'auto'].includes(pre!.style.pointerEvents)
    expect(reachable).toBe(true)
  } finally {
    await board.done()
  }
})
async function guest_draw_board() {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Surface } = await import('./surface')
  const { pencil_tools } = await import('./pencil_selection')
  const { createTLSchema, createTLStore, PageRecordType, toRichText } = await import('tldraw')
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/board' })
  const extra: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    navigator: win.navigator, location: win.location, HTMLElement: win.HTMLElement,
    Element: win.Element, Node: win.Node, SVGElement: win.SVGElement,
    HTMLIFrameElement: win.HTMLIFrameElement, matchMedia: win.matchMedia.bind(win),
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  }
  const saved = Object.entries(extra).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true,
  } })
  const box = { x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768, width: 1024, height: 768 }
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
    configurable: true, value: () => ({ ...box, toJSON: () => ({}) }),
  })
  const store = createTLStore({ schema: createTLSchema() })
  const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1',
    index: 'a1' as never })
  store.put([page])
  let editor: import('tldraw').Editor | null = null
  const container = win.document.createElement('div')
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(Surface, {
    store, initial_tool: 'draw', tools: pencil_tools, visibility: () => 'inherit' as const,
    onMount: (ed: import('tldraw').Editor) => {
      editor = ed
      ed.setCurrentPage(page.id)
      ed.createShape({ type: 'geo', x: 20, y: 20,
        props: { w: 560, h: 420, richText: toRichText('Greenhouse.tsx') },
        meta: { live: { name: 'Greenhouse.tsx', source } } })
    },
  })))
  await act(async () => {
    for (let n = 0; n < 30; n += 1) await Promise.resolve()
    for (let n = 0; n < 8; n += 1) await new Promise((done) => setTimeout(done, 5))
  })
  return { win, container, editor: () => editor!, async done() {
    await act(async () => root.unmount())
    for (const [key, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  } }
}
test('a guest touching a live component’s source only reads it', async () => {
  const board = await guest_draw_board()
  try {
    const pre = board.container.querySelector('.live-component pre') as HTMLElement | null
    const before = board.editor().getCurrentPageShapes().length
    const at = (x: number, buttons: number) => ({ bubbles: true, cancelable: true, pointerId: 7,
      button: 0, buttons, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: x })
    pre!.dispatchEvent(new board.win.PointerEvent('pointerdown', at(100, 1)) as unknown as Event)
    board.win.document.body.dispatchEvent(new board.win.PointerEvent('pointermove', at(170, 1)))
    pre!.dispatchEvent(new board.win.PointerEvent('pointerup', at(170, 0)) as unknown as Event)
    expect(board.editor().getCurrentPageShapes().length).toBe(before)
    const touch = new board.win.Event('touchstart', { bubbles: true, cancelable: true })
    pre!.dispatchEvent(touch as unknown as Event)
    expect(touch.defaultPrevented).toBe(false)
  } finally {
    await board.done()
  }
})
