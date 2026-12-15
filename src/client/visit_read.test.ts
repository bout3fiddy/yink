import { expect, test } from 'bun:test'
import { packs_read } from './packs_data'
import { board_prompt_read, devices_read, settings_read } from './settings_data'
import { update_read } from './update_data'
import { todos_read } from './todos_data'
import { during_visit } from './visit'

// A slow connection is still waiting at the moment the person changes
// screens. The outgoing read must release the transport in this same turn.
const readers = {
  settings: (gone: AbortSignal) => settings_read(gone),
  devices: (gone: AbortSignal) => devices_read(gone),
  prompt: (gone: AbortSignal) => board_prompt_read('default', gone),
  packs: (gone: AbortSignal) => packs_read(null, gone),
  sheet: (gone: AbortSignal) => packs_read('default', gone),
  update: (gone: AbortSignal) => update_read(false, gone),
  fresh: (gone: AbortSignal) => update_read(true, gone),
  todos: (gone: AbortSignal) => todos_read(null, gone),
  waiting: (gone: AbortSignal) => todos_read(1, gone),
}

for (const [name, read] of Object.entries(readers)) {
  test(name + ' ends at the address change, before the next screen renders', async () => {
    const before = globalThis.fetch
    const here = new AbortController()
    const seen: AbortSignal[] = []
    const reply = Promise.withResolvers<Response>()
    const send = async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init!.signal!)
      return reply.promise
    }
    globalThis.fetch = Object.assign(send, { preconnect: before.preconnect })
    try {
      const pending: Promise<unknown>[] = []
      const leave = during_visit(here.signal, (signal) => {
        pending.push(read(signal).catch(() => null))
      })
      here.abort()
      leave?.()
      const stopped = seen.map((signal) => signal.aborted)
      reply.resolve(Response.json({}))
      await Promise.all(pending)
      expect(stopped).toEqual([true])
    } finally {
      globalThis.fetch = before
    }
  })
}

for (const end of ['before', 'during', 'turn', 'unmount']) {
  test('a visit disposes once, leaving ' + end, () => {
    const visit = new AbortController()
    const seen: string[] = []
    if (end === 'before') visit.abort()
    const close = during_visit(visit.signal, (gone) => {
      seen.push('opened')
      gone.addEventListener('abort', () => seen.push('aborted'))
      if (end === 'during') visit.abort()
      return () => { seen.push('disposed') }
    })
    if (end === 'unmount') close?.()
    visit.abort()
    close?.()
    expect(seen).toEqual(end === 'before' ? [] : ['opened', 'aborted', 'disposed'])
  })
}

test('returning to the same address owns a new signal', () => {
  const prior = new AbortController()
  const back = new AbortController()
  const signals: AbortSignal[] = []
  during_visit(prior.signal, (signal) => { signals.push(signal) })
  prior.abort()
  const close = during_visit(back.signal, (signal) => { signals.push(signal) })
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  close?.()
  expect(signals[1]!.aborted).toBe(true)
})
