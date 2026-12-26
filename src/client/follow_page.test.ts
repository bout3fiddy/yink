import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { atom, type Editor, type TLPageId } from 'tldraw'
import type { FollowPlace } from '../shared/follow_state'
import { follow_hub } from './follow_client'
import { follow_page_turned } from './follow_bindings'
import { use_follow_page } from './follow_page'
function node(type: number, name: string, doc: unknown): any {
  const target = new EventTarget() as any; return new Proxy(target, {
    get(t, p: string) {
      if (p === 'nodeType') return type; if (p === 'nodeName' || p === 'tagName') return name
      if (p === 'namespaceURI') return 'http://www.w3.org/1999/xhtml'
      if (p === 'ownerDocument') return doc
      if (p === 'childNodes') return t.childNodes ??= []; if (p === 'style') return t.style ??= {}
      if (p === 'appendChild' || p === 'insertBefore') return (c: any) => c
      if (p === 'removeChild') return (c: any) => c
      if (p === 'setAttribute' || p === 'removeAttribute') return () => {}
      const value = Reflect.get(t, p, t)
      return typeof value === 'function' ? value.bind(t) : value
    },
    set(t, p, value) { t[p] = value; return true },
  })
}
function browser_install() {
  const doc = node(9, '#document', null)
  doc.documentElement = node(1, 'HTML', doc); doc.body = node(1, 'BODY', doc)
  doc.createElement = (tag: string) => node(1, tag.toUpperCase(), doc)
  doc.createTextNode = () => node(3, '#text', doc)
  const entries = { document: doc, window: Object.assign(new EventTarget(), {
    document: doc, location: { protocol: 'https:', host: 'x' }, setTimeout, clearTimeout,
    HTMLIFrameElement: class {},
  }), HTMLElement: class {}, Element: class {}, IS_REACT_ACT_ENVIRONMENT: true }
  const saved = Object.keys(entries).map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(entries))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  return { doc, restore() { for (const [key, prior] of saved) {
    if (prior) Object.defineProperty(globalThis, key, prior)
    else Reflect.deleteProperty(globalThis, key)
  } } }
}
const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve()
})
function remote_turn(page: string) {
  const place: FollowPlace = {
    board: 'default', place: null, page, chat_open: false, lane: null, seq: 1, writer: 'phone_tab',
  }
  for (const listener of follow_hub['place_listeners']) listener(place, false)
}
test('a local page turn supersedes a remote page turn still waiting for its page', async () => {
  const env = browser_install()
  const pages = atom('pages', {} as Record<string, unknown>)
  let current = 'page:one' as TLPageId
  const editor = {
    getCurrentPageId: () => current, setCurrentPage: (page: TLPageId) => { current = page },
    getPage: (page: string) => pages.get()[page],
  } as unknown as Editor
  function Harness() { use_follow_page('default', editor); return null }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    const cases = [
      ['page:two', null, 'page:two'], ['page:four', 'page:three', 'page:three'],
      ['page:five', 'page:one', 'page:one'],
    ] as const
    for (const [remote, local, expected] of cases) {
      current = 'page:one' as TLPageId
      remote_turn(remote)
      if (local !== null) { current = local as TLPageId; follow_page_turned('default', editor) }
      pages.set({ ...pages.get(), [remote]: { id: remote } })
      await settle(); await settle()
      expect(current).toBe(expected as TLPageId)
    }
  } finally {
    await act(async () => root.unmount()); env.restore()
  }
})
