// Run the shipped worker in isolation. The page answers only a requested piece.
// Control the header deadline so that a late page and a cancelled pull can be replayed.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'bun:test'
import { page_guard_headers } from '../server/http_gate'

const script = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')
const head = (status: number) => ({ head: { status, headers: [['content-length', '2']] } })

async function visit(pieces: unknown[] = []) {
  const asked = Promise.withResolvers<void>()
  const pulling = Promise.withResolvers<void>()
  const gone = new AbortController()
  let deadline: (() => void) | null = null
  let closed = 0
  let fetched = 0
  const commands: string[] = []
  const send = (data: unknown) => port.onmessage?.({ data })
  const port = {
    onmessage: null as null | ((event: { data: unknown }) => void),
    close: () => { closed++ },
    postMessage: (command: { more?: boolean; stop?: boolean }) => {
      if (command.stop) commands.push('stop')
      if (command.more) {
        commands.push('more')
        pulling.resolve()
        if (pieces.length > 0) queueMicrotask(() => send(pieces.shift()))
      }
    },
  }
  const client = { postMessage: () => asked.resolve() }
  const by_page = runInNewContext(script + '\nby_page', {
    self: { addEventListener() {}, clients: { get: async () => client } },
    MessageChannel: class { port1 = port },
    setTimeout: (callback: () => void, ms: number) => {
      expect(ms).toBe(20_000)
      deadline = callback
      return 1
    },
    clearTimeout: () => { deadline = null },
    fetch: async () => {
      fetched++
      return new Response('network')
    },
    Response, Headers, URL, ReadableStream, Uint8Array,
  })
  const request = new Request('https://board.example/api/video', { signal: gone.signal })
  const reply: Promise<Response> = by_page({ clientId: 'page', request })
  await asked.promise
  return {
    reply, send, commands, gone, pulling: pulling.promise,
    expire: () => deadline?.(),
    state: () => ({ closed, fetched, waiting: deadline !== null }),
  }
}

test('the header deadline gives the request to the network once', async () => {
  const page = await visit()
  page.expire()
  expect(await (await page.reply).text()).toBe('network')
  page.send(head(200))
  expect(page.commands).toEqual(['stop'])
  expect(page.state()).toEqual({ closed: 1, fetched: 1, waiting: false })
})

test('only a pass retries through the network, a failed read stays failed', async () => {
  const passed = await visit()
  passed.send({ pass: true })
  expect(await (await passed.reply).text()).toBe('network')
  expect(passed.commands).toEqual(['stop'])

  const failed = await visit()
  failed.send({ fail: true })
  expect((await failed.reply).type).toBe('error')
  expect(failed.state()).toEqual({ closed: 1, fetched: 0, waiting: false })
})

test('losing a page before the head or during a range pull retires the pending reply', async () => {
  for (const stage of ['head', 'range']) {
    const page = await visit()
    if (stage === 'range') {
      page.send(head(206))
      await page.pulling
    }
    page.gone.abort()
    page.send(head(206))
    page.expire()
    expect((await page.reply).type).toBe('error')
    expect(page.commands).toEqual(stage === 'head' ? ['stop'] : ['more', 'stop'])
    expect(page.state()).toEqual({ closed: 1, fetched: 0, waiting: false })
  }
})

test('a range comes together on demand, while a larger body stops at the limit', async () => {
  const page = await visit([{ piece: Uint8Array.of(7, 9).buffer }, { end: true }])
  page.send(head(206))
  const response = await page.reply
  expect(response.status).toBe(206)
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([7, 9])
  expect(page.commands).toEqual(['more', 'more'])
  expect(page.state()).toEqual({ closed: 1, fetched: 0, waiting: false })

  const large = await visit([{ piece: new ArrayBuffer(2 * 1024 * 1024 + 1) }])
  large.send(head(206))
  expect((await large.reply).type).toBe('error')
  expect(large.commands).toEqual(['more', 'stop'])
})

test('a page may end without a body before the worker requests any pieces', async () => {
  const page = await visit()
  page.send(head(200))
  page.send({ end: true })
  expect(await (await page.reply).text()).toBe('')
  expect(page.commands).toEqual([])
  expect(page.state()).toEqual({ closed: 1, fetched: 0, waiting: false })
})

test('cancelling while a stream pull waits sends one stop and ignores late replies', async () => {
  const page = await visit()
  page.send(head(200))
  const reader = (await page.reply).body!.getReader()
  const pending = reader.read()
  await page.pulling
  await reader.cancel()
  page.gone.abort()
  page.send({ end: true })
  expect((await pending).done).toBe(true)
  expect(page.commands).toEqual(['more', 'stop'])
  expect(page.state()).toEqual({ closed: 1, fetched: 0, waiting: false })
})

// A board's page is framed by none (http_gate.ts). Once kept, the worker serves it itself.
test('the app page kept on the device keeps the server guard on it', async () => {
  const kept = new Map<string, Response>()
  const cache = {
    match: async (path: string) => kept.get(path)?.clone(),
    put: async (path: string, answer: Response) => void kept.set(path, answer),
    keys: async () => [...kept.keys()].map((path) => new Request('https://board.example' + path)),
    delete: async (request: Request) => kept.delete(new URL(request.url).pathname),
  }
  const html = '<html data-board-native="true"><meta name="yink-files" content="/assets/app.js">'
  let fetch_handler = (_event: unknown) => {}
  runInNewContext(script, {
    self: {
      location: { origin: 'https://board.example' },
      addEventListener: (type: string, run: (event: unknown) => void) => {
        if (type === 'fetch') fetch_handler = run
      },
      clients: { matchAll: async () => [] },
    },
    caches: { open: async () => cache },
    fetch: async (asked: Request | string) =>
      String(typeof asked === 'string' ? asked : asked.url).endsWith('/assets/app.js')
        ? new Response('code')
        : new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } }),
    Request, Response, Headers, URL,
  })
  const open = async () => {
    const request = new Request('https://board.example/draw')
    Object.defineProperty(request, 'mode', { value: 'navigate' })
    const waiting: Promise<unknown>[] = []
    let answer: Promise<Response> | undefined
    fetch_handler({
      request,
      waitUntil: (promise: Promise<unknown>) => waiting.push(promise),
      respondWith: (given: Promise<Response>) => (answer = given),
    })
    const page = await answer!
    await Promise.all(waiting)
    return page
  }
  await open()
  const served = await open()
  expect(kept.has('/kept/page')).toBe(true)
  for (const [name, value] of Object.entries(page_guard_headers)) {
    expect(served.headers.get(name)).toBe(value)
  }
})
