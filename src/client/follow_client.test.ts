import { expect, test } from 'bun:test'
import { follow_apply, follow_drafts_max, follow_empty } from '../shared/follow_state'
import { microtasks_drain } from '../simulation/virtual_time'
import { FollowHub, follow_hub } from './follow_client'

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
  const window = Object.assign(new EventTarget(), {
    document,
    location: { protocol: 'https:', host: 'board.example' },
    setTimeout,
    clearTimeout,
  })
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

test('evicted drafts drop from client sequence tracking and deliver again if retyped', async () => {
  const hub = new FollowHub()
  const heard: { chat: string | null; text: string }[] = []
  hub.on_draft((draft) => heard.push({ chat: draft.chat, text: draft.text }))
  let host = follow_empty()
  let polled = Promise.withResolvers<void>()
  const restore = install(async (_url, init) => {
    if (init?.method === 'POST') return Response.json({ state: host })
    const out = Response.json(host)
    polled.resolve()
    polled = Promise.withResolvers<void>()
    return out
  })
  const wait_poll = async () => {
    await polled.promise
    await microtasks_drain()
  }
  try {
    hub.enable(true)
    await wait_poll()
    for (let i = 0; i < follow_drafts_max + 2; i += 1) {
      host = follow_apply(host, {
        kind: 'draft',
        board: 'default',
        chat: `Chat${i}`,
        text: `unsent ${i}`,
        writer: 'phone_tab',
      }).state
      await wait_poll()
      expect(hub.latest()?.version).toBe(host.version)
    }
    const seqs = (hub as unknown as { applied_draft_seq: Map<string, number> }).applied_draft_seq
    expect(seqs.size).toBe(follow_drafts_max)
    expect([...seqs.keys()].sort()).toEqual(Object.keys(host.drafts).sort())

    host = follow_apply(host, {
      kind: 'draft',
      board: 'default',
      chat: 'Chat0',
      text: 'back again',
      writer: 'phone_tab',
    }).state
    await wait_poll()
    await wait_poll()
    expect(heard.filter((one) => one.chat === 'Chat0').map((one) => one.text)).toEqual([
      'unsent 0',
      'back again',
    ])
    expect(seqs.size).toBe(follow_drafts_max)
  } finally {
    hub.enable(false)
    restore()
  }
})

for (const timing of ['before-failure', 'after-failure'] as const) {
  test('a lost place reply recovers to the committed local turn, remote ' + timing, async () => {
    const hub = new FollowHub()
    const seen: (string | null)[] = []
    hub.on_place((place) => seen.push(place.place))
    let server = follow_empty()
    let local: Parameters<typeof follow_apply>[1] | null = null
    const ack = Promise.withResolvers<Response>()
    let poll_reply = Promise.withResolvers<Response>()
    const restore = install(async (_url, init) => {
      if (init?.method !== 'POST') return poll_reply.promise
      local = JSON.parse(String(init.body))
      return ack.promise
    })
    const deliver_poll = async (state: typeof server) => {
      const current = poll_reply
      poll_reply = Promise.withResolvers<Response>()
      current.resolve(Response.json(state))
      await microtasks_drain()
    }
    try {
      hub.enable(true)
      await deliver_poll(server)
      hub.push_place({ board: null, place: 'settings' })
      await microtasks_drain()
      expect(local).not.toBeNull()

      const remote = follow_apply(server, {
        kind: 'place',
        board: null,
        place: 'home',
        writer: 'phone_tab_1234',
      }).state
      server = follow_apply(remote, local!).state

      if (timing === 'before-failure') {
        await new Promise((done) => setTimeout(done, 60))
        await deliver_poll(remote)
        expect(seen).toEqual([])
      }
      ack.reject(new TypeError('lost reply'))
      await microtasks_drain()
      if (timing === 'after-failure') {
        await new Promise((done) => setTimeout(done, 60))
        await deliver_poll(remote)
      }
      expect(seen).toEqual(['home'])

      await new Promise((done) => setTimeout(done, 60))
      await deliver_poll(server)
      expect(seen).toEqual(['home', 'settings'])

      await new Promise((done) => setTimeout(done, 60))
      await deliver_poll(server)
      expect(seen).toEqual(['home', 'settings'])
    } finally {
      hub.enable(false)
      restore()
    }
  })
}

test('epoch change resets sequences and rejects delayed replies from retired epochs', async () => {
  const hub = new FollowHub()
  const seen: { place: string | null; initial: boolean }[] = []
  hub.on_place((place, initial) => seen.push({ place: place.place, initial }))
  const e1 = '1'.repeat(16)
  const e2 = '2'.repeat(16)
  const replies: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const urls: string[] = []
  const restore = install(async (input, init) => {
    const raw = typeof input === 'string'
      ? input : input instanceof URL ? input.pathname + input.search : input.url
    if (init?.method !== 'POST') urls.push(raw)
    const next = Promise.withResolvers<Response>()
    replies.push(next)
    return next.promise
  })

  try {
    hub.enable(true)
    replies.shift()!.resolve(Response.json(follow_empty()))
    await microtasks_drain()
    expect(seen).toEqual([])

    await new Promise((done) => setTimeout(done, 60))
    const s1 = { ...snapshot(4, 'phone_tab_1234', 'home'), epoch: e1 }
    replies.shift()!.resolve(Response.json(s1))
    await microtasks_drain()
    expect(seen).toEqual([{ place: 'home', initial: false }])

    await new Promise((done) => setTimeout(done, 60))
    expect(urls.at(-1)).toBe(`/api/follow?since=4&epoch=${e1}`)
    const s2 = {
      ...follow_empty(),
      epoch: e2,
      version: 5,
      place: { ...follow_empty().place, seq: 1, writer: 'phone_tab_1234', place: 'settings' },
    }
    replies.shift()!.resolve(Response.json(s2))
    await microtasks_drain()
    expect(seen).toEqual([
      { place: 'home', initial: false },
      { place: 'settings', initial: false },
    ])
    expect(hub.latest()?.epoch).toBe(e2)

    await new Promise((done) => setTimeout(done, 60))
    const stale_e1 = { ...snapshot(9, 'phone_tab_1234', 'home'), epoch: e1 }
    replies.shift()!.resolve(Response.json(stale_e1))
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBe(e2)
    expect(hub.latest()?.version).toBe(5)
    expect(seen).toHaveLength(2)

    await new Promise((done) => setTimeout(done, 60))
    const stale_e2 = { ...follow_empty(), epoch: e2, version: 0 }
    replies.shift()!.resolve(Response.json(stale_e2))
    await microtasks_drain()
    expect(hub.latest()?.version).toBe(5)
  } finally {
    hub.enable(false)
    restore()
  }
})

test('a delayed pre-epoch legacy reply cannot roll back or retire a recovered epoch', async () => {
  const hub = new FollowHub()
  const seen: string[] = []
  hub.on_place((place) => seen.push(place.place ?? 'null'))
  const e2 = '2'.repeat(16)
  const replies: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const restore = install(async () => {
    const next = Promise.withResolvers<Response>()
    replies.push(next)
    return next.promise
  })

  try {
    hub.enable(true)
    replies.shift()!.resolve(Response.json(snapshot(2, 'phone_tab_1234', 'home')))
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBeUndefined()

    await new Promise((done) => setTimeout(done, 60))
    const recovered = { ...snapshot(1, 'phone_tab_1234', 'settings'), epoch: e2 }
    replies.shift()!.resolve(Response.json(recovered))
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBe(e2)

    await new Promise((done) => setTimeout(done, 60))
    replies.shift()!.resolve(Response.json(snapshot(9, 'phone_tab_1234', 'home')))
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBe(e2)
    expect(hub.latest()?.version).toBe(1)

    await new Promise((done) => setTimeout(done, 60))
    replies.shift()!.resolve(Response.json({ ...snapshot(2, 'phone_tab_1234', 'home'), epoch: e2 }))
    await microtasks_drain()
    expect(hub.latest()?.version).toBe(2)
    expect(seen).toEqual(['home', 'settings', 'home'])
  } finally {
    hub.enable(false)
    restore()
  }
})

for (const start of ['stamped', 'initial', 'legacy'] as const) {
  test('a delayed GET from a skipped recovery epoch cannot roll back POST, ' + start, async () => {
    const hub = new FollowHub()
    const ea = 'a'.repeat(16)
    const eb = 'b'.repeat(16)
    const ec = 'c'.repeat(16)
    const gets: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
    const posts: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
    const restore = install(async (_input, init) => {
      const next = Promise.withResolvers<Response>()
      if (init?.method === 'POST') posts.push(next)
      else gets.push(next)
      return next.promise
    })

    try {
      hub.enable(true)
      if (start !== 'initial') {
        const seed = start === 'stamped'
          ? { ...snapshot(2, 'phone_tab_1234', 'home'), epoch: ea }
          : snapshot(2, 'phone_tab_1234', 'home')
        gets.shift()!.resolve(Response.json(seed))
        await microtasks_drain()
        await new Promise((done) => setTimeout(done, 60))
      }
      const delayed_get = gets.shift()!
      hub.push_place({ board: null, place: 'settings' })
      await microtasks_drain()
      posts.shift()!.resolve(Response.json({
        state: { ...snapshot(1, 'phone_tab_1234', 'settings'), epoch: ec },
      }))
      await microtasks_drain()
      expect(hub.latest()?.epoch).toBe(ec)

      delayed_get.resolve(Response.json({ ...snapshot(1, 'phone_tab_1234', 'home'), epoch: eb }))
      await microtasks_drain()
      expect(hub.latest()?.epoch).toBe(ec)
      expect(hub.latest_place()?.place).toBe('settings')

      await new Promise((done) => setTimeout(done, 60))
      gets.shift()!.resolve(Response.json({ ...snapshot(2, 'phone_tab_1234', 'home'), epoch: ec }))
      await microtasks_drain()
      expect(hub.latest()?.epoch).toBe(ec)
      expect(hub.latest()?.version).toBe(2)
      expect(hub.latest_place()?.place).toBe('home')
    } finally {
      hub.enable(false)
      restore()
    }
  })
}

test('a delayed POST from a skipped recovery epoch cannot roll back a newer GET', async () => {
  const hub = new FollowHub()
  const ea = 'a'.repeat(16)
  const eb = 'b'.repeat(16)
  const ec = 'c'.repeat(16)
  const gets: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const posts: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const restore = install(async (_input, init) => {
    const next = Promise.withResolvers<Response>()
    if (init?.method === 'POST') posts.push(next)
    else gets.push(next)
    return next.promise
  })

  try {
    hub.enable(true)
    gets.shift()!.resolve(Response.json({ ...snapshot(2, 'phone_tab_1234', 'home'), epoch: ea }))
    await microtasks_drain()

    hub.push_place({ board: null, place: 'settings' })
    await microtasks_drain()
    const delayed_post = posts.shift()!
    await new Promise((done) => setTimeout(done, 60))
    gets.shift()!.resolve(Response.json({ ...snapshot(1, 'phone_tab_1234', 'home'), epoch: ec }))
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBe(ec)

    delayed_post.resolve(Response.json({
      state: { ...snapshot(1, 'phone_tab_1234', 'settings'), epoch: eb },
    }))
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBe(ec)
    expect(hub.latest_place()?.place).toBe('home')

    await new Promise((done) => setTimeout(done, 60))
    gets.shift()!.resolve(
      Response.json({ ...snapshot(2, 'phone_tab_1234', 'settings'), epoch: ec }),
    )
    await microtasks_drain()
    expect(hub.latest()?.epoch).toBe(ec)
    expect(hub.latest()?.version).toBe(2)
  } finally {
    hub.enable(false)
    restore()
  }
})

test('a read mark whose write failed is replayed when the connection returns', async () => {
  const hub = new FollowHub()
  let server = follow_empty()
  let offline = false
  const gets: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const restore = install(async (_url, init) => {
    if (init?.method !== 'POST') {
      const next = Promise.withResolvers<Response>()
      gets.push(next)
      return next.promise
    }
    const patch = JSON.parse(String(init.body))
    if (offline) throw new TypeError('offline')
    server = follow_apply(server, patch).state
    return Response.json({ state: server })
  })
  try {
    hub.enable(true)
    gets.shift()!.resolve(Response.json(server))
    await microtasks_drain()
    hub.push_read({ board: 'default', all: 5, lanes: { Chat: 2 } })
    await microtasks_drain()
    expect(server.reads.default?.all).toBe(5)
    offline = true
    hub.push_read({ board: 'default', all: 7 })
    await microtasks_drain()
    expect(server.reads.default?.all).toBe(5)
    offline = false
    await new Promise((done) => setTimeout(done, 80))
    gets.shift()!.resolve(Response.json({ version: server.version, unchanged: true }))
    await microtasks_drain()
    expect(server.reads.default?.all).toBe(7)
  } finally {
    hub.enable(false)
    restore()
  }
})

test('a place change whose write failed is replayed when the connection returns', async () => {
  const hub = new FollowHub()
  let server = follow_apply(follow_empty(), {
    kind: 'place',
    board: null,
    place: 'home',
    writer: 'phone_tab_1234',
  }).state
  let offline = false
  const gets: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const restore = install(async (_url, init) => {
    if (init?.method !== 'POST') {
      const next = Promise.withResolvers<Response>()
      gets.push(next)
      return next.promise
    }
    const patch = JSON.parse(String(init.body))
    if (offline) throw new TypeError('offline')
    server = follow_apply(server, patch).state
    return Response.json({ state: server })
  })
  try {
    hub.enable(true)
    gets.shift()!.resolve(Response.json(server))
    await microtasks_drain()
    expect(hub.latest()?.place.place).toBe('home')
    offline = true
    hub.push_place({ board: null, place: 'settings' })
    await microtasks_drain()
    expect(server.place.place).toBe('home')
    offline = false
    await new Promise((done) => setTimeout(done, 80))
    gets.shift()!.resolve(Response.json({ version: server.version, unchanged: true }))
    await microtasks_drain()
    expect(server.place.place).toBe('settings')
  } finally {
    hub.enable(false)
    restore()
  }
})


test('a refused draft clear drops the pending draft of this tab', async () => {
  const hub = new FollowHub()
  const posted: string[] = []
  const remote = follow_apply(follow_empty(), {
    kind: 'draft',
    board: 'default',
    text: 'other words',
    writer: 'tab_other_1234',
  }).state
  let polled = false
  const restore = install(async (_input, init) => {
    if (init?.method !== 'POST') {
      if (!polled) {
        polled = true
        return Response.json(remote)
      }
      return new Promise<Response>(() => {})
    }
    posted.push(JSON.parse(String(init.body)).text)
    return Response.json({ state: remote })
  })
  try {
    hub.enable(true)
    await microtasks_drain()
    expect(hub.latest()?.drafts.default?.text).toBe('other words')
    hub.push_draft('default', null, 'sent words')
    expect(hub.draft_clear_safe('default', null, 'sent words')).toBe(false)
    await Bun.sleep(260)
    await microtasks_drain()
    expect(posted).toEqual([])
    expect(hub.latest()?.drafts.default?.text).toBe('other words')
  } finally {
    hub.enable(false)
    restore()
  }
})

test('a cancelled lost draft write does not replay over newer remote text', async () => {
  const hub = new FollowHub()
  let server = follow_empty()
  const held = Promise.withResolvers<Response>()
  const reads: Array<ReturnType<typeof Promise.withResolvers<Response>>> = []
  const posted: string[] = []
  let local = ''
  let initial = true
  const restore = install(async (_url, init) => {
    if (init?.method === 'POST') {
      const raw = String(init.body)
      const patch = JSON.parse(raw)
      posted.push(patch.text)
      if (local === '') {
        local = raw
        return held.promise
      }
      server = follow_apply(server, patch).state
      return Response.json({ state: server })
    }
    if (initial) {
      initial = false
      return Response.json(server)
    }
    const next = Promise.withResolvers<Response>()
    reads.push(next)
    return next.promise
  })
  const stop = hub.on_draft(({ board, chat }) => hub.cancel_draft(board, chat))
  try {
    hub.enable(true)
    await microtasks_drain()
    hub.push_draft('default', null, 'typed here')
    await Bun.sleep(260)
    expect(posted).toEqual(['typed here'])
    expect(server.drafts.default).toBeUndefined()

    server = follow_apply(server, {
      kind: 'draft',
      board: 'default',
      text: 'remote words',
      writer: 'tab_other_writer',
    }).state
    reads.shift()!.resolve(Response.json(server))
    await microtasks_drain()
    expect(hub.latest()?.drafts.default?.text).toBe('remote words')

    const late = follow_apply(server, JSON.parse(local)).state
    expect(late.drafts.default?.text).toBe('remote words')
    server = late
    held.reject(new TypeError('lost reply'))
    await microtasks_drain()
    await Bun.sleep(60)
    reads.shift()!.resolve(Response.json(server))
    await microtasks_drain()
    await Bun.sleep(10)
    expect(server.drafts.default?.text).toBe('remote words')
  } finally {
    stop()
    hub.enable(false)
    restore()
  }
})

test('settling a sent draft does not restore an older remote one', async () => {
  const hub = new FollowHub()
  let server = follow_apply(follow_empty(), {
    kind: 'draft', board: 'default', text: 'remote words', writer: 'tab_device_other',
  }).state
  const posted: string[] = []
  const held = Promise.withResolvers<Response>()
  let initial = true
  const restore = install(async (_url, init) => {
    if (init?.method === 'POST') {
      const patch = JSON.parse(String(init.body))
      posted.push(patch.text)
      server = follow_apply(server, patch).state
      if (posted.length === 1) return held.promise
      return Response.json({ state: server })
    }
    if (!initial) return new Promise<Response>(() => {})
    initial = false
    return Response.json(server)
  })
  try {
    hub.enable(true)
    await microtasks_drain()
    expect(hub.latest()?.drafts.default?.text).toBe('remote words')
    hub.push_draft('default', null, 'local words')
    for (let turn = 0; turn < 200 && posted.length === 0; turn += 1) await Bun.sleep(2)
    expect(hub.draft_clear_safe('default', null, 'local words')).toBe(true)
    hub.push_draft('default', null, '', 'local words')
    held.resolve(Response.json({ state: server }))
    for (let turn = 0; turn < 200 && posted.length < 2; turn += 1) await Bun.sleep(2)
    expect(posted).toEqual(['local words', ''])
    expect(server.drafts.default?.text).toBe('')
  } finally {
    hub.enable(false)
    restore()
  }
  const hub2 = new FollowHub()
  let server2 = follow_apply(follow_empty(), {
    kind: 'draft', board: 'default', text: 'remote words', writer: 'tab_device_other',
  }).state
  const posted2: string[] = []
  let first2 = true
  const restore2 = install(async (_url, init) => {
    if (init?.method !== 'POST') {
      if (!first2) return new Promise<Response>(() => {})
      first2 = false
      return Response.json(server2)
    }
    const patch = JSON.parse(String(init.body))
    posted2.push(patch.text)
    server2 = follow_apply(server2, patch).state
    if (posted2.length === 1) throw new TypeError('lost reply')
    return Response.json({ state: server2 })
  })
  try {
    hub2.enable(true)
    await microtasks_drain()
    hub2.push_draft('default', null, 'local words')
    for (let turn = 0; turn < 200 && posted2.length === 0; turn += 1) await Bun.sleep(2)
    await Bun.sleep(20)
    hub2.push_draft('default', null, 'next words')
    expect(hub2.draft_clear_safe('default', null, 'next words')).toBe(true)
    hub2.push_draft('default', null, '', 'next words')
    for (let turn = 0; turn < 200 && server2.drafts.default?.text; turn += 1) await Bun.sleep(2)
    expect(server2.drafts.default?.text).toBe('')
  } finally {
    hub2.enable(false)
    restore2()
  }
})


test('a failed draft from a retired epoch cannot overwrite a newer draft', async () => {
  const hub = new FollowHub()
  const session = 'abcdabcdabcdabcd'
  const e1 = '1'.repeat(16)
  const e2 = '2'.repeat(16)
  const other = 'tab_other_1111'
  const phone = 'tab_phone_0000'
  let server = follow_apply(follow_empty(), {
    kind: 'place', board: null, place: 'home', writer: other,
  }).state
  server = follow_apply(server, {
    kind: 'draft', board: session, chat: 'Other', text: 'x', writer: other,
  }).state
  server = follow_apply(server, {
    kind: 'draft', board: session, text: 'older', writer: other,
  }).state
  server = { ...server, epoch: e1 }
  let attempts = 0
  let poll = Promise.withResolvers<Response>()
  const deliver_poll = async (state: typeof server) => {
    const current = poll
    poll = Promise.withResolvers<Response>()
    current.resolve(Response.json(state))
    await microtasks_drain()
  }
  const restore = install(async (_url, init) => {
    if (init?.method !== 'POST') return poll.promise
    const patch = JSON.parse(String(init.body))
    if (patch.kind === 'draft' && patch.text === 'stale words') {
      attempts += 1
      if (attempts === 1) throw new TypeError('offline')
      server = follow_apply(server, {
        kind: 'draft', board: session, text: 'newer words', writer: phone,
      }).state
    }
    const applied = follow_apply(server, patch)
    if (applied.changed) server = applied.state
    return Response.json({ state: server })
  })
  try {
    hub.enable(true)
    await deliver_poll(server)
    for (let turn = 0; turn < 300 && hub.latest()?.epoch !== e1; turn += 1) await Bun.sleep(2)
    expect(hub.latest()?.epoch).toBe(e1)
    hub.push_draft(session, null, 'stale words')
    for (let turn = 0; turn < 500 && attempts === 0; turn += 1) await Bun.sleep(2)
    expect(attempts).toBe(1)
    for (let turn = 0; turn < 500; turn += 1) {
      const writing = (hub as unknown as { writing: unknown }).writing
      if (writing === null) break
      await Bun.sleep(2)
    }
    server = follow_apply(follow_empty(), {
      kind: 'draft', board: session, chat: 'Other', text: 'b other', writer: phone,
    }).state
    server = { ...server, epoch: e2 }
    await deliver_poll(server)
    for (let turn = 0; turn < 800 && attempts < 2; turn += 1) await Bun.sleep(2)
    expect(attempts).toBeGreaterThanOrEqual(2)
    await Bun.sleep(20)
    expect(server.drafts[session]?.text).toBe('newer words')
  } finally {
    hub.enable(false)
    restore()
  }
})

async function with_hub(
  read: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  run: (hub: FollowHub) => Promise<void>,
) {
  const hub = new FollowHub()
  const restore = install(read)
  try {
    hub.enable(true)
    await microtasks_drain()
    await run(hub)
  } finally {
    hub.enable(false)
    restore()
  }
}

test('a cleared draft stays cleared after an epoch recovery and remount', async () => {
  const other = 'tab_other_0000'
  const empty = () => snapshot(1, other, 'home')
  let host: ReturnType<typeof follow_empty> = { ...empty(), epoch: '1'.repeat(16) }
  const posted: string[] = []
  const lost_now = Promise.withResolvers<void>()
  await with_hub(async (_url, init) => {
    if (init?.method !== 'POST') return Response.json(host)
    const patch = JSON.parse(String(init.body))
    posted.push(patch.text)
    if (patch.text === '') {
      lost_now.resolve()
      throw new TypeError('offline')
    }
    const applied = follow_apply(host, patch)
    if (applied.changed) host = applied.state
    return Response.json({ state: host })
  }, async (hub) => {
    hub.push_draft('default', null, 'typed words')
    await Bun.sleep(260)
    expect(host.drafts.default?.text).toBe('typed words')
    host = empty()
    hub.push_draft('default', null, '', 'typed words')
    await lost_now.promise
    hub.enable(false)
    hub.enable(true)
    await Bun.sleep(100)
    expect(host.drafts.default).toBeUndefined()
    expect(posted.filter((text) => text === 'typed words')).toEqual(['typed words'])
  })
})

test('a draft edit in flight across a subscription restart reaches the host', async () => {
  const other = 'tab_other_0000'
  let host: ReturnType<typeof follow_empty> = {
    ...snapshot(1, other, 'home'), epoch: '1'.repeat(16),
  }
  const first = Promise.withResolvers<Response>()
  const posted: { text: string; epoch?: string }[] = []
  await with_hub(async (_url, init) => {
    if (init?.method !== 'POST') return Response.json(host)
    const patch = JSON.parse(String(init.body))
    posted.push(patch)
    if (posted.length === 1) return first.promise
    const applied = follow_apply(host, patch)
    if (applied.changed) host = applied.state
    return Response.json({ state: host })
  }, async (hub) => {
    hub.push_draft('default', null, 'typed words')
    for (let turn = 0; turn < 200 && posted.length === 0; turn += 1) await Bun.sleep(2)
    hub.enable(false)
    host = { ...snapshot(1, other, 'settings'), epoch: '2'.repeat(16) }
    hub.enable(true)
    for (let turn = 0; turn < 200 && hub.latest()?.epoch !== host.epoch; turn += 1) {
      await Bun.sleep(2)
    }
    first.resolve(Response.json({ state: host }))
    for (let turn = 0; turn < 500 && posted.length < 2; turn += 1) await Bun.sleep(2)
    expect(posted.length).toBe(2)
    expect(host.drafts.default?.text).toBe('typed words')
  })
})

test('an initial remote page is kept before its board is opened on a browser tab', async () => {
  let state = follow_apply(follow_empty(), {
    kind: 'place', board: 'default', place: null, page: 'page:two', chat_open: false,
    writer: 'tab_phone_1234',
  }).state
  follow_hub.enable(false)
  await microtasks_drain()
  const restore = install(async (_url, init) => {
    if (init?.method !== 'POST') return Response.json(state)
    const patch = JSON.parse(String(init.body))
    state = follow_apply(state, patch).state
    return Response.json({ state })
  })
  const win = new (await import('happy-dom')).Window({ url: 'https://board.example/' })
  const saved = ['window', 'document'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: win.document })
  const { page_key } = await import('./board_pages')
  const { follow_board_chosen, use_follow_sync } = await import('./follow_bindings')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT',
    { configurable: true, writable: true, value: true })
  win.localStorage.setItem(page_key('default'), 'page:one')
  const seen: string[] = []
  function Harness() {
    use_follow_sync('draw', true, ['default'], (id) => seen.push(id), () => {})
    return null
  }
  const root = createRoot(win.document.createElement('div') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    for (let turn = 0; turn < 400 && state.place.page === 'page:one'; turn += 1) {
      await act(async () => Bun.sleep(2))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await act(async () => Bun.sleep(20))
    expect(win.localStorage.getItem(page_key('default'))).toBe('page:two')
    await act(async () => follow_board_chosen('draw', 'default'))
    for (let turn = 0; turn < 400 && state.version === 1; turn += 1) {
      await act(async () => Bun.sleep(2))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(state.place.page).toBe('page:two')
  } finally {
    await act(async () => root.unmount())
    follow_hub.enable(false)
    for (const { key, descriptor: was } of [...saved].reverse()) {
      if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
    }
    restore()
    if (prior) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', prior)
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  }
})
