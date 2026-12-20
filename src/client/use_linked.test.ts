import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { use_linked_known } from './use_linked'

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
  hidden = false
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

function timer_queue() {
  let next_id = 1
  const pending = new Map<number, () => void>()
  return {
    setTimeout(run: () => void) {
      const id = next_id++
      pending.set(id, run)
      return id
    },
    clearTimeout(id: number) {
      pending.delete(id)
    },
    run_all() {
      const runs = [...pending.values()]
      pending.clear()
      for (const run of runs) run()
    },
  }
}

function browser_install(timers?: ReturnType<typeof timer_queue>) {
  const doc = new StubDoc()
  const entries: Record<string, unknown> = {
    document: doc,
    window: Object.assign(new EventTarget(), {
      document: doc,
      setTimeout: timers?.setTimeout ?? setTimeout,
      clearTimeout: timers?.clearTimeout ?? clearTimeout,
      HTMLIFrameElement: class {},
    }),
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

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
}

test('switching sessions clears the previous board linked state until answered', async () => {
  const env = browser_install()
  const before = globalThis.fetch
  const second = Promise.withResolvers<boolean>()
  const first_again = Promise.withResolvers<boolean>()
  let first_calls = 0
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('0123456789abcdef')) {
        first_calls += 1
        if (first_calls === 1) {
          return Response.json({ session: '0123456789abcdef', linked: true })
        }
        return Response.json({ session: '0123456789abcdef', linked: await first_again.promise })
      }
      return Response.json({ session: 'fedcba9876543210', linked: await second.promise })
    },
    { preconnect: before.preconnect },
  ) as typeof fetch

  const seen: { linked: boolean | null } = { linked: null }
  let session: string | null = '0123456789abcdef'
  function Harness() {
    seen.linked = use_linked_known(session)
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    expect(seen.linked).toBe(true)

    // Switching boards returns null immediately while the second board has not answered.
    session = 'fedcba9876543210'
    await act(async () => root.render(createElement(Harness)))
    expect(seen.linked).toBeNull()

    // Returning to the first board stays null until a fresh status reply arrives.
    session = '0123456789abcdef'
    await act(async () => root.render(createElement(Harness)))
    expect(seen.linked).toBeNull()

    session = 'fedcba9876543210'
    await act(async () => root.render(createElement(Harness)))
    await act(async () => second.resolve(false))
    await flush()
    expect(seen.linked).toBe(false)
  } finally {
    second.resolve(false)
    first_again.resolve(false)
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('unchanged status polls do not re-render consumers, while changes still update', async () => {
  const timers = timer_queue()
  const env = browser_install(timers)
  const before = globalThis.fetch
  const session = '0123456789abcdef'
  let answer = true
  let fail = false
  let polls = 0
  globalThis.fetch = Object.assign(
    async () => {
      polls += 1
      if (fail) throw new Error('offline')
      return Response.json({ session, linked: answer })
    },
    { preconnect: before.preconnect },
  ) as typeof fetch

  let renders = 0
  const seen: { linked: boolean | null } = { linked: null }
  function Harness() {
    renders += 1
    seen.linked = use_linked_known(session)
    return null
  }
  const step = async () => {
    await act(async () => timers.run_all())
    await flush()
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await flush()
    expect(seen.linked).toBe(true)
    expect(polls).toBe(1)
    const settled = renders

    await step()
    await step()
    expect(polls).toBe(3)
    expect(seen.linked).toBe(true)
    expect(renders).toBe(settled)

    fail = true
    await step()
    fail = false
    await step()
    expect(polls).toBe(5)
    expect(seen.linked).toBe(true)
    expect(renders).toBe(settled)

    answer = false
    await step()
    expect(seen.linked).toBe(false)
    expect(renders).toBe(settled + 1)

    await step()
    expect(seen.linked).toBe(false)
    expect(renders).toBe(settled + 1)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})
