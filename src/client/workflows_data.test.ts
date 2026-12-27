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
