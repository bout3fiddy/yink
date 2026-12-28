import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { chat_scope } from './chat_scope'
import { TalkTake } from './talk_take'
import { microphone_taken } from './voice_record'
type Sent = { phrase?: number; length_ms?: number; audio?: string }
async function stopped(refuse_tail: boolean): Promise<{ ready: boolean; posts: Sent[] }> {
  class Recorder {
    static isTypeSupported = () => true
    state = 'inactive'
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => {} })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const grants = [Promise.resolve(stream as unknown as MediaStream)]
  const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  const saved: [string, PropertyDescriptor | undefined][] = []
  const put = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      saved.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
  }
  put({
    document: new EventTarget(),
    window: Object.assign(new EventTarget(), { isSecureContext: true }),
    MediaRecorder: Recorder,
    navigator: {
      audioSession: { type: 'auto' },
      mediaDevices: { getUserMedia: () => grants.shift() ?? denied() },
    },
  })
  const fetch_before = globalThis.fetch
  const posts: Sent[] = []
  globalThis.fetch = Object.assign(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.body) return new Response(null, { status: 404 })
    const body = JSON.parse(String(init.body)) as Sent
    posts.push(body)
    if (refuse_tail && posts.filter((body) => body.phrase !== undefined).length > 1) {
      return Response.json({ message: 'The board refused the take.' }, { status: 409 })
    }
    return new Response(null, { status: 200 })
  }, { preconnect: fetch_before.preconnect }) as typeof fetch
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  const editor = { getCurrentPageId: () => 'page:test', isIn: () => false } as unknown as Editor
  const take = new TalkTake('default', scope)
  const drain = async () => { for (let i = 0; i < 10; i += 1) await microtasks_drain() }
  try {
    take.start(editor, 'lasso')
    await drain()
    time.advance(2100)
    take.pause()
    await drain()
    take.resume()
    take.lasso({ ids: ['shape:one'], crossed: 0, points: [{ x: 0, y: 0 }] })
    take.stop()
    await drain()
    return { ready: await take.held.get()[0]!.board_ready, posts }
  } finally {
    take.dispose()
    scope.close()
    await microphone_taken(time).catch(() => undefined)
    globalThis.fetch = fetch_before
    for (const [name, was] of saved) {
      was ? Object.defineProperty(globalThis, name, was)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
}
test('a stopped take is ready only once its closing piece is kept', async () => {
  const refused = await stopped(true)
  expect(refused.ready).toBe(false)
  const kept = await stopped(false)
  expect(kept.posts.some((body) => 'length_ms' in body)).toBe(true)
  expect(kept.ready).toBe(true)
})
