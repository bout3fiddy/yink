import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { microtasks_drain } from '../simulation/virtual_time'
import { page_shots_io } from './page_shots'
import { preview_request } from './preview_request'
import { poll_fetch } from './poll_fetch'

const editor = { store: { get: () => undefined } } as unknown as Editor

// A burst of uploads can outlive the list. Keep the generation-aware
// write and the list's JSON in the same budget as chat and pictures.
for (const protocol of ['http:', 'https:']) {
  test(protocol + ' missing previews and chat share only the local limit', async () => {
    const original = globalThis.fetch
    const old = Object.getOwnPropertyDescriptor(globalThis, 'location')
    Object.defineProperty(globalThis, 'location', {
      configurable: true, value: new URL(protocol + '//localhost/s/default'),
    })
    const starts: string[] = []
    const release = Promise.withResolvers<void>()
    const gone = new AbortController()
    const newer = new AbortController()
    const send = async (input: RequestInfo | URL, init?: RequestInit) => {
      starts.push(String(input).split('?')[0] + ' ' + (init?.method ?? 'GET'))
      await release.promise
      return Response.json({ pages: {} })
    }
    globalThis.fetch = Object.assign(send, { preconnect: original.preconnect })
    try {
      const io = page_shots_io(editor, 'default')
      const give = (id: string, owner: AbortController) =>
        io.give('page:' + id, 'a'.repeat(16), new Blob(['image']), owner.signal)
      const first = give('a', gone)
      const second = give('b', newer)
      const chat = poll_fetch('/api/whiteboard/chat', { signal: gone.signal })
      const list = io.offered(newer.signal)
      await microtasks_drain()
      const upload = '/api/page-shots PUT'
      const poll = '/api/whiteboard/chat GET'
      const all = [upload, upload, poll, '/api/page-shots GET']
      expect(starts).toEqual(protocol === 'http:' ? [upload, poll] : all)
      if (protocol === 'http:') newer.abort()
      release.resolve()
      expect(await first).toBe(true)
      expect(await second).toBe(protocol === 'https:')
      expect(await list).toEqual(protocol === 'http:' ? null : new Map())
      expect((await chat).ok).toBe(true)
      expect(starts).toEqual(protocol === 'http:' ? [upload, poll] : all)
    } finally {
      gone.abort()
      newer.abort()
      release.resolve()
      globalThis.fetch = original
      if (old) Object.defineProperty(globalThis, 'location', old)
      else Reflect.deleteProperty(globalThis, 'location')
      await microtasks_drain()
    }
  })
}

test('both preview sizes release a refused body before the next media request', async () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: new URL('http://localhost/s/default'),
  })
  const before = globalThis.fetch
  const stop = new AbortController()
  const release = Promise.withResolvers<void>()
  const seen: string[] = []
  const send = async (input: RequestInfo | URL) => {
    seen.push(String(input).split('?')[0]!)
    return new Response(new ReadableStream({
      async cancel() {
        await release.promise
        seen.push('released')
      },
    }), { status: 409 })
  }
  globalThis.fetch = Object.assign(send, { preconnect: before.preconnect })
  try {
    const { signal } = stop
    const stage = preview_request('/api/drawing.png', { signal }, async (r) => r.ok)
    const io = page_shots_io(editor, 'default')
    const page = io.give('page:a', 'a'.repeat(16), new Blob(['image']), signal)
    await microtasks_drain()
    expect(seen).toEqual(['/api/drawing.png'])
    release.resolve()
    expect(await Promise.all([stage, page])).toEqual([false, false])
    expect(seen).toEqual(['/api/drawing.png', 'released', '/api/page-shots', 'released'])
  } finally {
    release.resolve()
    stop.abort()
    globalThis.fetch = before
    if (old) Object.defineProperty(globalThis, 'location', old)
    else Reflect.deleteProperty(globalThis, 'location')
    await microtasks_drain()
  }
})
