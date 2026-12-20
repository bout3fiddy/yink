import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { use_todos } from './todos_data'

class StubNode extends EventTarget {
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  parentNode: StubNode | null = null
  childNodes: StubNode[] = []
  style = { setProperty() {}, removeProperty() {} }
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    readonly ownerDocument: StubDoc | null,
  ) {
    super()
  }
  get tagName() {
    return this.nodeName
  }
  appendChild(child: StubNode) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore(child: StubNode, before: StubNode | null) {
    child.parentNode = this
    const at = before ? this.childNodes.indexOf(before) : -1
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    return child
  }
  removeChild(child: StubNode) {
    const at = this.childNodes.indexOf(child)
    if (at >= 0) this.childNodes.splice(at, 1)
    child.parentNode = null
    return child
  }
  setAttribute() {}
  removeAttribute() {}
  get firstChild(): StubNode | null {
    return this.childNodes[0] ?? null
  }
  get lastChild(): StubNode | null {
    return this.childNodes.at(-1) ?? null
  }
  get nextSibling(): StubNode | null {
    const list = this.parentNode?.childNodes
    return list ? (list[list.indexOf(this) + 1] ?? null) : null
  }
}

class StubDoc extends StubNode {
  documentElement = new StubNode(1, 'HTML', this)
  body = new StubNode(1, 'BODY', this)
  visibilityState = 'visible'
  constructor() {
    super(9, '#document', null)
    this.documentElement.appendChild(this.body)
  }
  createElement(tag: string) {
    return new StubNode(1, tag.toUpperCase(), this)
  }
  createTextNode() {
    return new StubNode(3, '#text', this)
  }
}

function browser_install() {
  const doc = new StubDoc()
  const entries: Record<string, unknown> = {
    document: doc,
    window: Object.assign(new EventTarget(), {
      document: doc,
      location: { reload() {}, protocol: 'https:', host: 'localhost' },
      HTMLIFrameElement: class {},
      setTimeout,
      clearTimeout,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
    }),
    navigator: {},
    HTMLElement: StubNode,
    Element: StubNode,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(entries).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  return {
    doc,
    restore() {
      for (const [key, prior] of saved) {
        if (prior) Object.defineProperty(globalThis, key, prior)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}

test('to-dos feed stops while hidden, ignores hidden retry, and wakes when visible', async () => {
  const env = browser_install()
  const state = { version: 1, items: [], muted_boards: [], skip_streaks: {}, skipped_keys: {} }
  let calls = 0
  let retry!: () => void
  const fetch_before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 2))
      return new Response(JSON.stringify(state), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    { preconnect: fetch_before.preconnect },
  ) as typeof fetch

  function Probe() {
    retry = use_todos(true).retry
    return null
  }

  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Probe)))
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(calls).toBeGreaterThan(0)

    env.doc.visibilityState = 'hidden'
    env.doc.dispatchEvent(new Event('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const hidden_calls = calls
    retry()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(calls).toBe(hidden_calls)

    env.doc.visibilityState = 'visible'
    env.doc.dispatchEvent(new Event('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(calls).toBeGreaterThan(hidden_calls)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    env.restore()
  }
})
