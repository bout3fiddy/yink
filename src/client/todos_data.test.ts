import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { use_todos } from './todos_data'
import { use_workflows } from './workflows_data'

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

// A page left open while its computer took a newer Yink kept eight workflows on screen where
// there were four, without a word: each answer had a field it did not know (2026-12-23).
test('a page too old to read an answer says so, keeps its list, and waits to ask', async () => {
  const env = browser_install()
  const todos = { version: 1, items: [], muted_boards: [], skip_streaks: {}, skipped_keys: {} }
  const flows = { version: 1, cursor: 0, workflows: [], runs: [] }
  let newer = false
  let calls = 0
  const fetch_before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async (asked: unknown) => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 2))
      const known = String(asked).startsWith('/api/todos') ? todos : flows
      return Response.json(newer ? { ...known, version: 'later' } : known)
    },
    { preconnect: fetch_before.preconnect },
  ) as typeof fetch

  let seen!: { todo: ReturnType<typeof use_todos>; flow: ReturnType<typeof use_workflows> }
  function Probe() {
    seen = { todo: use_todos(true), flow: use_workflows(true) }
    return null
  }

  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const settled = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)))
  try {
    await act(async () => root.render(createElement(Probe)))
    await settled()
    expect([seen.todo.behind, seen.flow.behind]).toEqual([false, false])

    newer = true
    seen.todo.retry()
    seen.flow.retry()
    await settled()
    expect([seen.todo.behind, seen.flow.behind]).toEqual([true, true])
    expect([seen.todo.offline, seen.flow.offline]).toEqual([false, false])
    expect(seen.todo.state).toEqual(todos)
    expect(seen.flow.state).toMatchObject(flows)
    const asked = calls
    await settled()
    expect(calls).toBe(asked)

    newer = false
    seen.todo.retry()
    seen.flow.retry()
    await settled()
    expect([seen.todo.behind, seen.flow.behind]).toEqual([false, false])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    env.restore()
  }
})

// A restored computer answers with the state it has now, even when its version went back.
test('a restored answer replaces the held workflows and a later write is shown', async () => {
  const env = browser_install()
  const fetch_before = globalThis.fetch
  const kept = {
    id: 'fedcba9876543210', board: 'default', recipe: 'Do it.', schedule: null, created_at_ms: 1,
  }
  const flow = (version: number, name: string) => ({
    version, cursor: 0, runs: [], workflows: [{ ...kept, name }],
  })
  let current = flow(57, 'Before restore')
  globalThis.fetch = Object.assign(
    async (input: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        current = flow(41, 'Changed after restore')
        return Response.json({ state: current })
      }
      const since = new URL(String(input), 'http://yink.test').searchParams.get('since')
      const unchanged = since !== null && Number(since) === current.version
      return Response.json(unchanged ? { version: current.version, unchanged } : current)
    },
    { preconnect: fetch_before.preconnect },
  ) as typeof fetch
  const { workflow_schedule } = await import('./workflows_data')
  let seen!: ReturnType<typeof use_workflows>
  const shown = () => [seen.state?.version, seen.state?.workflows.map((one) => one.name)]
  function Probe() {
    seen = use_workflows(true)
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const settled = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)))
  const ask = { days: [1], from: null, until: null, done: false, on: true }
  try {
    await act(async () => root.render(createElement(Probe)))
    await settled()
    expect(shown()).toEqual([57, ['Before restore']])
    current = flow(40, 'After restore')
    seen.retry()
    await settled()
    expect(shown()).toEqual([40, ['After restore']])
    await act(async () => {
      await workflow_schedule('fedcba9876543210', { ...ask, minute: 600 })
    })
    expect(shown()).toEqual([41, ['Changed after restore']])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    env.restore()
  }
})

// A plain-text 404 from whatever else answers at the address is not the computer refusing the
// list: the to-dos and the workflows keep what they hold, as they do when it cannot be reached.
test('only the computer itself closes the to-dos and workflows feed', async () => {
  const env = browser_install()
  const todos = { version: 1, items: [], muted_boards: [], skip_streaks: {}, skipped_keys: {} }
  const flows = { version: 1, cursor: 0, workflows: [], runs: [] }
  let answer: 'state' | 'plain' | 'feature_off' = 'state'
  const fetch_before = globalThis.fetch
  globalThis.fetch = Object.assign(
    async (asked: unknown) => {
      await new Promise((resolve) => setTimeout(resolve, 2))
      if (answer === 'plain')
        return new Response('Nothing here.', {
          status: 404,
          headers: { 'content-type': 'text/plain' },
        })
      if (answer === 'feature_off')
        return Response.json({ code: 'feature_off', message: 'Switched off.' }, { status: 404 })
      return Response.json(String(asked).startsWith('/api/todos') ? todos : flows)
    },
    { preconnect: fetch_before.preconnect },
  ) as typeof fetch

  let seen!: { todo: ReturnType<typeof use_todos>; flow: ReturnType<typeof use_workflows> }
  function Probe() {
    seen = { todo: use_todos(true), flow: use_workflows(true) }
    return null
  }

  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const settled = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)))
  const ask_again = () => {
    seen.todo.retry()
    seen.flow.retry()
  }
  try {
    await act(async () => root.render(createElement(Probe)))
    await settled()
    expect([seen.todo.state, seen.flow.state]).toEqual([todos, flows])

    answer = 'plain'
    await act(async () => {
      ask_again()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    expect([seen.todo.closed, seen.todo.offline]).toEqual([false, true])
    expect([seen.todo.state, seen.flow.state]).toEqual([todos, flows])
    expect(seen.flow.offline).toBe(true)

    answer = 'feature_off'
    await act(async () => {
      ask_again()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    expect([seen.todo.closed, seen.todo.offline]).toEqual([true, false])
    expect([seen.todo.state, seen.flow.state, seen.flow.offline]).toEqual([null, null, false])
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    env.restore()
  }
})
