import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { EditorContext } from 'tldraw'
import { sqlite_open } from '../runtime/sqlite'
import { SqliteFeedStore } from '../server/sqlite_feed'
import { DataFeedContext, DataFeedStore } from './data_feed'
import { DataWidgetShape } from './data_widgets'

function browser(win: Window) {
  const values: [string, unknown][] = [
    ['window', win], ['document', win.document], ['navigator', win.navigator],
    ['HTMLElement', win.HTMLElement], ['Element', win.Element], ['Node', win.Node],
    ['localStorage', win.localStorage], ['ResizeObserver', win.ResizeObserver],
    ['MutationObserver', win.MutationObserver], ['getComputedStyle', win.getComputedStyle],
    ['requestAnimationFrame', (fn: () => void) => setTimeout(fn, 0)],
    ['cancelAnimationFrame', (n: number) => clearTimeout(n)], ['IS_REACT_ACT_ENVIRONMENT', true],
  ]
  return values.map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
}

test('a failed feed query says what went wrong in the widget', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-widget-'))
  const db = sqlite_open(path.join(dir, 'metrics.sqlite'))
  db.exec('CREATE TABLE other (n INTEGER)')
  db.close()
  const sql = 'SELECT value FROM recent'
  const feed = new SqliteFeedStore(dir)
  const response = feed.query_batch('metrics', [{ id: 'q0', sql }])
  feed.close()
  fs.rmSync(dir, { recursive: true, force: true })
  const result = response.results.q0
  expect(result?.ok).toBe(false)
  const error = result?.ok === false ? result.error : ''
  const win = new Window({ url: 'http://localhost/' })
  const saved = browser(win)
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes('/query')
      ? Response.json(response)
      : new Response('{}', { status: 404 })) as typeof fetch
  const store = new DataFeedStore('probe')
  const shape = { props: { w: 320, h: 90 } } as never
  const editor = { markEventAsHandled() {} } as never
  const meta = { kind: 'metrics', feed: 'metrics', sql } as never
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => {
      root.render(
        createElement(EditorContext.Provider, { value: editor },
          createElement(DataFeedContext.Provider, { value: store },
            createElement(DataWidgetShape, { shape, meta, drawn: null }))))
    })
    for (let i = 0; i < 100 && store.results.get().size === 0; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    await act(async () => { await Promise.resolve() })
    expect(box.textContent ?? '').toContain(error)
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    globalThis.fetch = fetch_before
    win.close()
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a header control lists the choices the widget params filter for', async () => {
  const { feed_route } = await import('../server/http_feeds')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-widget-choices-'))
  const db = sqlite_open(path.join(dir, 'runs.sqlite'))
  db.exec('CREATE TABLE choices (name TEXT, country TEXT)')
  db.prepare('INSERT INTO choices VALUES (?, ?)').run('Monday', 'US')
  db.prepare('INSERT INTO choices VALUES (?, ?)').run('Dienstag', 'DE')
  db.close()
  const feed = new SqliteFeedStore(dir)
  const win = new Window({ url: 'http://localhost/' })
  const saved = browser(win)
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(`http://localhost${String(input)}`, init)
    return feed_route(request, new URL(request.url), feed)
  }) as typeof fetch
  const store = new DataFeedStore('widget-choices')
  const shape = { props: { w: 420, h: 66 } } as never
  const editor = { markEventAsHandled() {} } as never
  const meta = {
    kind: 'header',
    feed: 'runs',
    title: 'Chooser',
    params: { country: 'US' },
    controls: [{ key: 'day', options_sql: 'SELECT name AS value, name AS label FROM choices ' +
      'WHERE country = :country ORDER BY name' }],
  } as never
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => {
      root.render(
        createElement(EditorContext.Provider, { value: editor },
          createElement(DataFeedContext.Provider, { value: store },
            createElement(DataWidgetShape, { shape, meta, drawn: null }))))
    })
    for (let i = 0; i < 100 && store.results.get().size === 0; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    await act(async () => { await Promise.resolve() })
    const words = [...box.querySelectorAll('button')].map((b) => b.textContent ?? '')
    expect(words).toEqual(['Monday'])
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    feed.close()
    globalThis.fetch = fetch_before
    win.close()
    fs.rmSync(dir, { recursive: true, force: true })
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
