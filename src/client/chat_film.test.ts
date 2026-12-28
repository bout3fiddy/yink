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
