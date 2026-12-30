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

test('a play whose reply is lost keeps its key for the next press', async () => {
  const id = '000000000000000b'
  const other = '000000000000000d'
  const posts: Record<string, unknown>[] = []
  const lost = () => {
    throw new TypeError('lost reply')
  }
  const lost_body = () =>
    new Response(
      new ReadableStream({ start: (controller) => controller.error(new TypeError('lost')) }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  const run = {
    id: '000000000000000c', workflow: id, board: 'default', phase: 'started',
    request_id: '00000000-0000-7000-8000-000000000001',
    by: { kind: 'person' }, started_at_ms: 1, outcome: null,
  }
  const state_with = (key: string) => ({
    state: { version: 1, cursor: 0, workflows: [], runs: [{ ...run, cause: `play:${key}` }] },
  })
  let played_key = ''
  const replies: (() => Response)[] = [
    lost,
    () => Response.json({}),
    lost_body,
    () => Response.json({}),
    () => Response.json({ code: 'invalid_key', message: 'Bad key.' }, { status: 400 }),
    () => Response.json({}),
    lost,
    () => Response.json(state_with(played_key)),
    () => Response.json({}),
  ]
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response(null, { status: 503 })
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    posts.push(body)
    if (body.action === 'play' && body.id === id) played_key = String(body.key)
    return replies.shift()!()
  }) as typeof fetch
  try {
    const first = await workflow_play(id)
    const replayed = await workflow_play(id)
    expect(first.ok).toBe(false)
    expect(replayed.ok).toBe(true)
    expect(posts).toHaveLength(2)
    expect(posts[1]?.key === posts[0]?.key).toBe(true)
    await workflow_play(id)
    const after_body_lost = await workflow_play(id)
    expect(after_body_lost.ok).toBe(true)
    expect(posts).toHaveLength(4)
    expect(posts[3]?.key === posts[2]?.key).toBe(true)
    const refused = await workflow_play(id)
    const fresh = await workflow_play(id)
    expect(refused.ok).toBe(false)
    expect(fresh.ok).toBe(true)
    expect(posts).toHaveLength(6)
    expect(posts[5]?.key !== posts[4]?.key).toBe(true)
    const settled_lost = await workflow_play(id)
    expect(settled_lost.ok).toBe(false)
    const other_play = await workflow_play(other)
    expect(other_play.ok).toBe(true)
    const after_settle = await workflow_play(id)
    expect(after_settle.ok).toBe(true)
    expect(posts).toHaveLength(9)
    expect(posts[8]?.key !== posts[6]?.key).toBe(true)
  } finally {
    globalThis.fetch = fetch_before
  }
})
