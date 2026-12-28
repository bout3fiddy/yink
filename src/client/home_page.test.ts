import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import type { BoardSession } from '../shared/board_session'
import { HomeOverview } from './home_page'
import type { HomeNews } from './home_latest'
import { page_visit_keep } from './page_visits'

const board: BoardSession = {
  id: '0123456789abcdef', name: 'Plans', named_by: 'person', created_at_ms: 1,
}
const latest = { agents: [], entries: [] } as unknown as HomeNews
const overview = {
  scope: 'home' as const, latest, list: [board], asks: [],
  onOpen() {}, onChoose() {}, onCheck() {},
}

function storage_fired(win: Window, key: string) {
  const event = new win.Event('storage')
  Object.defineProperty(event, 'key', { value: key })
  win.dispatchEvent(event)
}

test('Home Last visited shows visits and renames written in another tab', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => root.render(createElement(HomeOverview, overview)))
    expect(box.textContent).not.toContain('Pricing page')

    await act(async () => {
      page_visit_keep(board.id, 'page:pricing', 1_000, undefined, 'Pricing page')
      storage_fired(win, `yink-page-visits-${board.id}`)
    })
    expect(box.textContent).toContain('Pricing page')

    await act(async () => {
      page_visit_keep(board.id, 'page:pricing', 2_000, undefined, 'Renamed page')
      storage_fired(win, `yink-page-visits-${board.id}`)
    })
    expect(box.textContent).toContain('Renamed page')
    expect(box.textContent).not.toContain('Pricing page')
  } finally {
    await act(async () => root.unmount())
    win.close()
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('Home says when its news could not be read, and Retry reads it', async () => {
  const { use_latest } = await import('./home_latest')
  const { kept_refuse } = await import('./kept')
  const win = new Window({ url: 'http://localhost/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const fetch_before = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls += 1
    return calls === 1
      ? Response.json(
          { code: 'storage_failure', message: 'Could not read the boards.' },
          { status: 503 },
        )
      : Response.json({ entries: [], boards: [] })
  }) as unknown as typeof fetch
  function Harness() {
    const latest = use_latest()
    return createElement(HomeOverview, {
      scope: 'home', latest, list: [], asks: [],
      onOpen() {}, onChoose() {}, onCheck() {},
    })
  }
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    kept_refuse()
    await act(async () => root.render(createElement(Harness)))
    for (let i = 0; i < 40; i += 1) {
      await act(async () => {
        await Promise.resolve()
      })
    }
    expect(box.textContent).toContain('Could not read Home')

    const retry = Array.from(box.querySelectorAll('button')).find((one) =>
      one.textContent?.includes('Retry'),
    )
    expect(retry).toBeDefined()
    await act(async () => {
      retry!.click()
    })
    for (let i = 0; i < 40; i += 1) {
      await act(async () => {
        await Promise.resolve()
      })
    }
    expect(calls).toBeGreaterThan(1)
    expect(box.textContent).toContain('Nothing waits for you.')
  } finally {
    await act(async () => root.unmount())
    kept_refuse()
    globalThis.fetch = fetch_before
    win.close()
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
