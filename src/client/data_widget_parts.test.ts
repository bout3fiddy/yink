import { expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Editor } from 'tldraw'
async function stone_page(tool: 'draw' | 'select') {
  const win = new Window({ url: 'http://localhost/board' })
  const extra: Record<string, unknown> = {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id), navigator: win.navigator,
    location: win.location, getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: win.matchMedia.bind(win),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    FontFace: class { status = 'loaded'; load() { return Promise.resolve(this) } },
  }
  for (const key of ['HTMLElement', 'Element', 'Node', 'SVGElement', 'HTMLIFrameElement',
    'MutationObserver'] as const) extra[key] = win[key]
  const saved = Object.entries(extra).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const })
  Object.assign(win.Element.prototype, { setPointerCapture: () => {},
    releasePointerCapture: () => {}, hasPointerCapture: () => false })
  const t = await import('tldraw')
  Object.defineProperty(win.document, 'fonts', { configurable: true, value: {
    [Symbol.iterator]: function* () {}, add() {}, load: async () => [], check: () => true } })
  const box = { top: 0, left: 0, right: 1024, bottom: 768, width: 1024, height: 768,
    x: 0, y: 0, toJSON: () => ({}) }
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect',
    { configurable: true, value: () => box })
  const store = t.createTLStore({ schema: t.createTLSchema() }), P = t.PageRecordType
  const page = P.create({ id: P.createId('page'), name: 'P', index: 'a1' as never })
  store.put([page])
  const [{ Surface }, { DataFeedProvider }] = await Promise.all([
    import('./surface'), import('./data_feed')])
  const container = win.document.createElement('div'); win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(DataFeedProvider,
    { session: 'board', editor: null, children: createElement(Surface, { store,
      initial_tool: tool, visibility: () => 'inherit' as const,
      onMount: (editor: Editor) => {
        editor.setCurrentPage(page.id)
        editor.createShape({ type: 'geo', x: 20, y: 20,
          props: { w: 400, h: 160, richText: t.toRichText('Stone') },
          meta: { bind: { feed: 'plots', sql: "SELECT 'one' AS label",
            tap_set: { picked: 'yes' } } } })
      } }) })))
  await act(async () => {
    for (let n = 0; n < 40; n += 1) await Promise.resolve()
    for (let n = 0; n < 10; n += 1) await new Promise((done) => setTimeout(done, 5))
  })
  const editor = t.tleditors.getMounted()[0]!
  return { win, container, editor, done: async () => {
    await act(async () => root.unmount())
    for (const [key, prior] of saved.reverse()) prior
      ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key)
    win.close()
  } }
}
test('a tool held does not ink the board when a bound stone is tapped', async () => {
  const page = await stone_page('draw')
  try {
    const stone = page.container.querySelector('.dw-stone') as unknown as Element
    const before = page.editor.getCurrentPageShapes().length
    const init = { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch',
      isPrimary: true, button: 0, clientX: 80, clientY: 80 }
    for (const shiftKey of [false, true]) {
      const fire = (name: string, buttons: number) => stone.dispatchEvent(
        new page.win.PointerEvent(name, { ...init, shiftKey, buttons }) as never)
      await act(async () => {
        fire('pointerdown', 1)
        fire('pointerup', 0)
        for (let n = 0; n < 10; n += 1) await Promise.resolve()
      })
      expect(page.editor.getCurrentPageShapes().length).toBe(before)
    }
  } finally { await page.done() }
})
