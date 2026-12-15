import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { Prng } from '../simulation/prng'
import { globals_install, microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { page_shots_io } from './page_shots'
import { PictureReads } from './picture_reads'
import { preview_put, preview_request } from './preview_request'
import { poll_fetch } from './poll_fetch'

const editor = { store: { get: () => undefined } } as unknown as Editor

function connection(protocol = 'http:') {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: new URL(protocol + '//localhost/s/default'),
  })
  const before = globalThis.fetch
  const clock = new VirtualTime()
  const restore = globals_install(clock, new Prng(55))
  return {
    clock,
    answer(send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
      globalThis.fetch = Object.assign(send, { preconnect: before.preconnect })
    },
    async restore() {
      globalThis.fetch = before
      if (old) Object.defineProperty(globalThis, 'location', old)
      else Reflect.deleteProperty(globalThis, 'location')
      restore()
      await microtasks_drain()
    },
  }
}

// A burst of uploads can outlive the list. Keep the generation-aware
// write and the list's JSON in the same budget as chat and pictures.
for (const protocol of ['http:', 'https:']) {
  test(protocol + ' missing previews and chat share only the local limit', async () => {
    const host = connection(protocol)
    const starts: string[] = []
    const release = Promise.withResolvers<void>()
    const gone = new AbortController()
    const newer = new AbortController()
    const send = async (input: RequestInfo | URL, init?: RequestInit) => {
      starts.push(String(input).split('?')[0] + ' ' + (init?.method ?? 'GET'))
      await release.promise
      return Response.json({ pages: {} })
    }
    host.answer(send)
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
      await host.restore()
    }
  })
}

test('both preview sizes release a refused body before the next media request', async () => {
  const host = connection()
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
  host.answer(send)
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
    await host.restore()
  }
})

for (const path of ['/api/page-shots', '/api/drawing.png']) {
  test(path + ' cannot strand a live board behind an unanswered upload', async () => {
    const host = connection()
    const board = new AbortController()
    const seen: string[] = []
    const pictures = new PictureReads(async (src) => {
      seen.push('photo')
      return src
    })
    const send = async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push('upload')
      if (seen.length > 1) return new Response(null, { status: 204 })
      const signal = init!.signal!
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    host.answer(send)
    try {
      const upload = () => preview_put(path, new Blob(['image']), board.signal)
      const pending = upload().catch((error: Error) => error.name)
      const photo = pictures.read('picture')
      await poll_fetch('/api/status', {}, async () => {
        seen.push('poll')
        return Response.json({})
      })
      expect(seen).toEqual(['upload', 'poll'])
      const until = host.clock.now_ms() + 15_000
      while (host.clock.run_next(until)) {}
      await microtasks_drain()
      expect(seen).toEqual(['upload', 'poll', 'photo'])
      expect(await pending).toBe('AbortError')
      expect(await photo).toBe('picture')
      expect(board.signal.aborted).toBe(false)
      expect(await upload()).toBe(true)
    } finally {
      board.abort()
      pictures.stop()
      await host.restore()
    }
  })
}

test('the idle keeper still checks after busy slots outlast a foreground list', async () => {
  const host = connection()
  const board = new AbortController()
  const unblock = Promise.withResolvers<void>()
  const started: string[] = []
  const send = async (input: RequestInfo | URL) => {
    started.push(String(input).split('?')[0]!)
    await unblock.promise
    return Response.json({ pages: {} })
  }
  host.answer(send)
  try {
    const io = page_shots_io(editor, 'default')
    const { signal } = board
    const pic = io.give('page:a', 'a'.repeat(16), new Blob(['image']), signal)
    const chat = poll_fetch('/api/whiteboard/chat', { signal })
    const list = io.offered(signal)
    const keeper = io.offered(signal, 'idle')
    const until = host.clock.now_ms() + 2000
    while (host.clock.run_next(until)) {}
    await microtasks_drain()
    expect(await list).toBeNull()
    expect(started).toHaveLength(2)
    unblock.resolve()
    await Promise.all([pic, chat])
    expect(await keeper).toEqual(new Map())
    expect(started).toEqual(['/api/page-shots', '/api/whiteboard/chat', '/api/page-shots'])
  } finally {
    board.abort()
    unblock.resolve()
    await host.restore()
  }
})
