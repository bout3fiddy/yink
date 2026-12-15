import { expect, test } from 'bun:test'
import { follow_empty } from '../shared/follow_state'
import { follow_hub } from './follow_client'

// Holding the POST across an off/on cycle exercises an answer which has already
// left the tab. A new subscription must own its own first place and drafts.
test('a disabled Follow writer cannot move a new subscription', async () => {
  const before = globalThis.fetch
  const previous = ['window', 'document'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = Object.assign(new EventTarget(), { document, setTimeout, clearTimeout })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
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
  globalThis.fetch = Object.assign(read, { preconnect: before.preconnect })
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
    globalThis.fetch = before
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
