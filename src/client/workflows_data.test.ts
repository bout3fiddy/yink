// Play from the computer's plain http address, where a browser gives no `crypto.randomUUID`.

import { expect, test } from 'bun:test'
import { workflow_key_pattern } from '../shared/workflows'
import { workflow_play, type WorkflowWrite } from './workflows_data'

const workflow_id = '000000000000000a'

test('play sends a request from a page at the plain http address of the computer', async () => {
  const posts: Record<string, unknown>[] = []
  const fetch_before = globalThis.fetch
  const crypto_before = globalThis.crypto
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return Response.json({})
    }
    return new Response(null, { status: 503 })
  }) as typeof fetch
  const plain_http_crypto = {
    getRandomValues: <T extends ArrayBufferView>(array: T): T =>
      crypto_before.getRandomValues(array),
  }
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    writable: true,
    value: plain_http_crypto,
  })

  try {
    let first: WorkflowWrite | null = null
    let second: WorkflowWrite | null = null

    try {
      first = await workflow_play(workflow_id)
      second = await workflow_play(workflow_id)
    } catch {
      first = null
      second = null
    }

    expect(posts).toHaveLength(2)
    expect(first?.ok).toBe(true)
    expect(second?.ok).toBe(true)
    expect(workflow_key_pattern.test(String(posts[0]?.key))).toBe(true)
    expect(workflow_key_pattern.test(String(posts[1]?.key))).toBe(true)
    expect(posts[1]?.key).not.toBe(posts[0]?.key)
    expect(posts.map((post) => post.id)).toEqual([workflow_id, workflow_id])
  } finally {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      writable: true,
      value: crypto_before,
    })
    globalThis.fetch = fetch_before
  }
})

test('a damaged workflows file says what is wrong instead of only offline', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Window } = await import('happy-dom')
  const { use_workflows } = await import('./workflows_data')
  const { WorkflowsView } = await import('./workflow_view')
  const win = new Window({ url: 'http://localhost/' })
  const values: [string, unknown][] = [
    ['window', win],
    ['document', win.document],
    ['navigator', win.navigator],
    ['HTMLElement', win.HTMLElement],
    ['Element', win.Element],
    ['Node', win.Node],
    ['localStorage', win.localStorage],
    ['IS_REACT_ACT_ENVIRONMENT', true],
  ]
  const saved = values.map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const fetch_before = globalThis.fetch
  const message = 'Damaged workflows.state holds what it may not. Check the workflows file.'
  globalThis.fetch = (async () =>
    Response.json({ code: 'storage_failure', message }, { status: 503 })) as unknown as typeof fetch
  function Probe() {
    const snapshot = use_workflows(true)
    return createElement(WorkflowsView, {
      page: {
        enabled: true,
        snapshot,
        selected: null,
        open() {},
        close() {},
        typed: { current: () => false },
      },
      workflows: [],
      boards: [],
      project: null,
      agents: [],
    })
  }
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => root.render(createElement(Probe)))
    for (let i = 0; i < 100 && !(box.textContent ?? '').includes('Damaged'); i += 1) {
      await act(async () => {
        await Promise.resolve()
      })
    }
    const shown = box.textContent ?? ''
    expect(shown).toContain(message)
    expect(shown).not.toContain('Could not reach your Mac')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    win.close()
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
