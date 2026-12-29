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
import type { DataWidgetMeta } from '../shared/data_feed'
import { DataFeedStore } from './data_feed'
import { LeafWidget } from './data_leaf'

const sql = 'SELECT kind, label, line, lines, look, sub, mood FROM rows ORDER BY rowid'

test('a cut leaf label keeps whole characters and stays in its room', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-leaf-'))
  const db = sqlite_open(path.join(dir, 'files.sqlite'))
  db.exec('CREATE TABLE rows (kind TEXT, label TEXT, line INTEGER, lines INTEGER, ' +
    'look TEXT, sub TEXT, mood TEXT)')
  const insert = db.prepare('INSERT INTO rows VALUES (?, ?, ?, ?, ?, ?, ?)')
  insert.run('leaf', 'a.ts', 1, 40, '', '', 'clear')
  for (const label of ['😀😀😀😀😀', 'Leaf 😀', 'C.ts', 'D.ts'])
    insert.run('near', label, 0, 0, 'moved', '', '')
  db.close()
  const feed = new SqliteFeedStore(dir), response = feed.query_batch('files', [{ id: 'q0', sql }])
  feed.close()
  const win = new Window({ url: 'http://localhost/' })
  const values = {
    window: win, document: win.document, navigator: win.navigator, Node: win.Node,
    HTMLElement: win.HTMLElement, Element: win.Element, localStorage: win.localStorage,
    ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.keys(values).map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes('/query')
      ? Response.json(response)
      : new Response('{}', { status: 404 })) as typeof fetch
  const store = new DataFeedStore('leaf-test'), meta: DataWidgetMeta = {
    kind: 'leaf', feed: 'files', sql,
  }
  const editor = { markEventAsHandled() {} } as never
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => {
      root.render(
        createElement(EditorContext.Provider, { value: editor },
          createElement(LeafWidget, { store, meta, w: 300, h: 320 })))
    })
    for (let i = 0; i < 100 && store.results.get().size === 0; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    await act(async () => { await Promise.resolve() })
    const texts = [...box.querySelectorAll('text.dl-inside')].map((node) => node.textContent ?? '')
    const cut = texts[0]!
    expect(texts).toHaveLength(4)
    expect([cut.startsWith('😀'), cut.endsWith('…'), cut.length <= 8]).toEqual([true, true, true])
    expect(new TextDecoder().decode(new TextEncoder().encode(cut))).toBe(cut)
    expect(texts[1]).toBe('Leaf 😀')
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    globalThis.fetch = fetch_before
    win.close()
    for (const [key, prior] of saved)
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
