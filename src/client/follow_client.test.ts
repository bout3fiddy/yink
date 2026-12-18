import { expect, test } from 'bun:test'
import { follow_apply, follow_empty } from '../shared/follow_state'
import { microtasks_drain } from '../simulation/virtual_time'
import { FollowHub, follow_hub } from './follow_client'

// Holding the POST across an off/on cycle exercises an answer which has already
// left the tab. A new subscription must own its own first place and drafts.
test('a disabled Follow writer cannot move a new subscription', async () => {
  const first = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const posted: string[] = []
  const read = (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.method !== 'POST') {
      return new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('closed')), { once: true })
      })
    }
    const patch = JSON.parse(String(init.body))
    posted.push(patch.text)
    if (posted.length === 1) return first.promise
    started.resolve()
    return Promise.resolve(Response.json({}))
  }
  const restore = install(read)
  try {
    follow_hub.enable(true)
    follow_hub.push_draft('default', null, '')
    follow_hub.enable(false)
    follow_hub.enable(true)
    follow_hub.push_draft('default', null, 'queued')
    follow_hub.push_draft('default', null, '')
    first.resolve(Response.json({ state: { ...follow_empty(), version: 12 } }))
    await started.promise
    expect(posted).toEqual(['', ''])
    expect(follow_hub.latest()).toBeNull()
  } finally {
    follow_hub.enable(false)
    restore()
  }
})

function snapshot(seq: number, writer: string, place: string) {
  const empty = follow_empty()
  return { ...empty, version: seq, place: { ...empty.place, seq, writer, place } }
}

const cases = ['acknowledged', 'failed', 'newer', 'queued', 'stopped'] as const
for (const end of cases) {
  test('a phone turn meets a local turn, ' + end, async () => {
    const hub = new FollowHub()
    const seen: (string | null)[] = []
    hub.on_place((place) => seen.push(place.place))
    const blocked = Promise.withResolvers<Response>()
    const older = Promise.withResolvers<Response>()
    const post = Promise.withResolvers<Response>()
    let writer = ''
    const fetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return older.promise
      const patch = JSON.parse(String(init.body))
      writer = patch.writer
      if (patch.kind === 'place') return post.promise
      if (end === 'queued') return blocked.promise
      return Response.json({ state: follow_empty() })
    }

    const restore = install(fetch)
    try {
      hub.enable(true)
      hub.push_read({ board: 'default', all: 0 })
      if (end !== 'queued') await microtasks_drain()
      hub.push_place({ board: null, place: 'settings' })
      const project = 'project-0123456789abcdef'
      const turn = end === 'newer' ? snapshot(3, 'phone_tab', project) :
        snapshot(1, 'phone_tab', 'home')
      older.resolve(Response.json(turn))
      await microtasks_drain()
      expect(hub.latest()?.version).toBe(turn.version)
      expect(seen).toEqual([])
      expect(hub.latest_place()).toBeNull()

      if (end === 'stopped') hub.enable(false)
      blocked.resolve(Response.json({}))
      await microtasks_drain()
      const ack = snapshot(2, writer, 'settings')
      const failed = new Response(null, { status: 503 })
      post.resolve(end === 'failed' ? failed : Response.json({ state: ack }))
      await microtasks_drain()
      expect(seen).toEqual(end === 'failed' ? ['home'] : end === 'newer' ? [project] : [])
      if (end === 'stopped') expect(hub.latest_place()).toBeNull()
      else expect(hub.latest_place()).toEqual((end === 'failed' || end === 'newer' ?
        turn : ack).place)
    } finally {
      hub.enable(false)
      restore()
    }
  })
}

function install(read: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const before = globalThis.fetch
  const previous = ['window', 'document'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = Object.assign(new EventTarget(), { document, setTimeout, clearTimeout })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  globalThis.fetch = Object.assign(read, { preconnect: before.preconnect })
  return () => {
    globalThis.fetch = before
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

test('a large read history syncs in bounded writes without losing any chat', async () => {
  const hub = new FollowHub()
  const lanes = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`chat-${i}`, 70]))
  const sizes: number[] = []
  let host = follow_empty()
  const restore = install(async (_url, init) => {
    if (init?.method !== 'POST') return new Promise<Response>(() => {})
    const patch = JSON.parse(String(init.body))
    sizes.push(Object.keys(patch.lanes).length)
    host = follow_apply(host, patch).state
    return Response.json({ state: host })
  })
  try {
    hub.enable(true)
    hub.push_read({ board: 'default', all: 1, lanes })
    await microtasks_drain()
    expect(sizes).toEqual([32, 32, 6])
    expect(hub.latest()?.reads.default).toEqual({ all: 1, lanes })
  } finally {
    hub.enable(false)
    restore()
  }
})
