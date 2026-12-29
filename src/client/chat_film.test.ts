import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { use_film, type Film } from './chat_film'
import { browser_install } from './todo_sheet.test'

const requests: FakeXHR[] = []

class FakeXHR {
  aborted = false
  responseType = ''
  status = 0
  response: unknown = null
  upload: { onprogress: null | ((event: unknown) => void) } = { onprogress: null }
  onload: null | (() => void) = null
  onerror: null | (() => void) = null
  onabort: null | (() => void) = null
  open() {}
  setRequestHeader() {}
  send() { requests.push(this) }
  abort() {
    if (this.aborted) return
    this.aborted = true
    this.onabort?.()
  }
}

test('a video chosen on one board leaves another board upload alone', async () => {
  const env = browser_install()
  const doc = env.doc
  const make = doc.createElement.bind(doc)
  doc.createElement = ((tag: string) => {
    const node = make(tag)
    if (tag === 'video') Object.assign(node, { load() {}, pause() {} })
    return node
  }) as typeof doc.createElement
  const page = window as unknown as { setTimeout: () => number; clearTimeout: () => void }
  page.setTimeout = () => 0
  page.clearTimeout = () => {}
  const before = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: FakeXHR })

  const seen = new Map<string, Film>()
  const ones = [
    { id: 'a1', session: 'aaaaaaaaaaaaaaaa', chat: 'm-1fd877e005778aba-1' },
    { id: 'a2', session: 'aaaaaaaaaaaaaaaa', chat: 'm-1fd877e005778aba-2' },
    { id: 'a3', session: 'aaaaaaaaaaaaaaaa', chat: 'm-1fd877e005778aba-3' },
    { id: 'a4', session: 'aaaaaaaaaaaaaaaa', chat: 'm-1fd877e005778aba-4' },
    { id: 'b1', session: 'bbbbbbbbbbbbbbbb', chat: 'm-1fd877e005778aba-5' },
  ]
  function Item({ id, session, chat }: (typeof ones)[number]) {
    seen.set(id, use_film(session, chat, () => true, () => {}, () => {}))
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)

  try {
    await act(async () =>
      root.render(createElement('div', null, ...ones.map((one) => createElement(Item, one)))),
    )
    for (const one of ones) {
      const file = new File([new TextEncoder().encode(one.id)], `${one.id}.mp4`, {
        type: 'video/mp4',
      })
      await act(async () => seen.get(one.id)!.choose(file))
    }
    expect(seen.get('a1')?.arriving?.state).toBe('arriving')
    expect(seen.get('b1')?.arriving?.state).toBe('arriving')
    expect(requests.filter((request) => request.aborted)).toHaveLength(0)
  } finally {
    await act(async () => root.unmount())
    if (before) Object.defineProperty(globalThis, 'XMLHttpRequest', before)
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest')
    env.restore()
  }
})

test('a fourth video in another chat keeps a chats waiting video', async () => {
  const env = browser_install()
  const doc = env.doc
  const make = doc.createElement.bind(doc)
  doc.createElement = ((tag: string) => {
    const node = make(tag)
    if (tag === 'video') {
      Object.assign(node, { load: () => node.dispatchEvent(new Event('error')), pause() {} })
    }
    return node
  }) as typeof doc.createElement
  const page = window as unknown as { setTimeout: () => number; clearTimeout: () => void }
  page.setTimeout = () => 0
  page.clearTimeout = () => {}
  const before = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: FakeXHR })
  const session = 'cccccccccccccccc'
  const seen = new Map<string, Film>()
  const chats = { a: `${session}-a`, b: `${session}-b` }
  function Item({ id, chat }: { id: string; chat: string }) {
    seen.set(id, use_film(session, chat, () => true, () => {}, () => {}))
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  const flush = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve()
  }
  const send = async (id: string, name: string) => {
    const bytes = new TextEncoder().encode(name)
    const file = new File([bytes], `${name}.mp4`, { type: 'video/mp4' })
    const at = requests.length
    await act(async () => seen.get(id)!.choose(file))
    const request = requests[at]
    if (request === undefined) throw Error('request')
    await act(async () => {
      request.status = 200
      request.response = {
        code: 'video_kept',
        video: { type: 'video/mp4', bytes: bytes.length, sha256: name.padEnd(64, '0') },
      }
      request.onload?.()
      await flush()
    })
  }
  const hash = (name: string) => name.padEnd(64, '0')
  try {
    await act(async () =>
      root.render(
        createElement(
          'div',
          null,
          ...Object.entries(chats).map(([id, chat]) => createElement(Item, { key: id, id, chat })),
        ),
      ),
    )
    await send('a', 'a1')
    expect(seen.get('a')?.film_of(hash('a1'))).not.toBeNull()
    for (const name of ['b2', 'c3', 'd4', 'e5']) await send('b', name)
    expect(seen.get('b')?.film_of(hash('e5'))).not.toBeNull()
    expect(seen.get('a')?.film_of(hash('a1'))).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    if (before) Object.defineProperty(globalThis, 'XMLHttpRequest', before)
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest')
    env.restore()
  }
})

test('a video left on its way holds the page until it has reached the board', async () => {
  const { page_held } = await import('./page_hold')
  const env = browser_install()
  try {
    expect(page_held()).toBe(true)
    for (const request of requests) request.onerror?.()
    await new Promise((done) => setTimeout(done, 0))
    expect(page_held()).toBe(false)
  } finally {
    env.restore()
  }
})

test('a video upload with no direct line holds the page until it has ended', async () => {
  const { page_held } = await import('./page_hold')
  const { road_send } = await import('./roads')
  const sent: Upload[] = []
  class Upload {
    upload: { onprogress: null | ((event: unknown) => void) } = { onprogress: null }
    onload: null | (() => void) = null
    onerror: null | (() => void) = null
    onabort: null | (() => void) = null
    open() {}
    setRequestHeader() {}
    send() { sent.push(this) }
    abort() { this.onabort?.() }
  }
  const before = globalThis.XMLHttpRequest
  Object.assign(globalThis, { XMLHttpRequest: Upload })
  const video = new Blob(['video'], { type: 'video/mp4' })
  try {
    const alone = road_send('/api/video', {}, video, () => undefined, null)
    expect(page_held()).toBe(true)
    const twin = road_send('/api/video', {}, video, () => undefined, null)
    expect(page_held()).toBe(true)
    sent[0]!.onerror?.()
    await alone.done.catch(() => undefined)
    expect(page_held()).toBe(true)
    sent[1]!.onload?.()
    await twin.done
    expect(page_held()).toBe(false)
  } finally {
    if (before) globalThis.XMLHttpRequest = before
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest')
  }
})


test('four videos in other chats keep a chats upload on its way', async () => {
  const env = browser_install()
  const doc = env.doc
  const make = doc.createElement.bind(doc)
  doc.createElement = ((tag: string) => {
    const node = make(tag)
    if (tag === 'video') Object.assign(node, { load() {}, pause() {} })
    return node
  }) as typeof doc.createElement
  const page = window as unknown as { setTimeout: () => number; clearTimeout: () => void }
  page.setTimeout = () => 0
  page.clearTimeout = () => {}
  const before = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: FakeXHR })
  const session = 'ffffffffffffffff'
  const ids = ['a', 'b1', 'b2', 'b3', 'b4']
  const seen = new Map<string, Film>()
  function Item({ id }: { id: string }) {
    seen.set(id, use_film(session, `${session}-${id}`, () => true, () => {}, () => {}))
    return null
  }
  const root = createRoot(doc.createElement('DIV') as unknown as Element)
  const choose = async (id: string) => {
    const file = new File([new TextEncoder().encode(id)], `${id}.mp4`, { type: 'video/mp4' })
    await act(async () => seen.get(id)!.choose(file))
  }
  try {
    await act(async () =>
      root.render(
        createElement(
          'div',
          null,
          ...ids.map((id) => createElement(Item, { key: id, id })),
        ),
      ),
    )
    const mark = requests.length
    await choose('a')
    for (const id of ids.slice(1)) await choose(id)
    expect(requests[mark]!.aborted).toBe(false)
    expect(seen.get('a')?.arriving?.state).toBe('arriving')
  } finally {
    await act(async () => root.unmount())
    if (before) Object.defineProperty(globalThis, 'XMLHttpRequest', before)
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest')
    env.restore()
  }
})
