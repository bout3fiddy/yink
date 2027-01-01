import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { use_one_write, type Written } from './one_write'
import { browser_install } from './todo_sheet.test'

type Run = (write: () => Promise<Written>, then?: () => void) => void
type Seen = { busy: boolean; error: string | null; run: Run }
let key: string | undefined
const seen: Seen = { busy: false, error: null, run: () => {} }
function Harness() {
  Object.assign(seen, use_one_write(key))
  return null
}

test('the newest save is kept when its key returns to the one in flight', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const drawn: string[] = []
  const said: string[] = []
  const holds: { resolve: (done: Written) => void }[] = []
  const send = (name: string) => () => {
    drawn.push(name)
    const held = Promise.withResolvers<Written>()
    holds.push(held)
    return held.promise
  }
  const show = async (next: string) => {
    key = next
    await act(async () => root.render(createElement(Harness)))
  }
  const press = async (next: string, name: string) => {
    await show(next)
    await act(async () => seen.run(send(name), () => said.push(name)))
  }
  try {
    await show('a')
    await act(async () => seen.run(send('a1'), () => said.push('a1')))
    await press('b', 'b')
    await press('a', 'a2')
    expect(drawn).toEqual(['a1'])
    await act(async () => {
      holds[0]!.resolve({ ok: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(drawn).toEqual(['a1', 'a2'])
    expect(said).toEqual([])
    await act(async () => {
      holds[1]!.resolve({ ok: false, message: 'Could not reach your Mac.' })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(seen.error).toBe('Could not reach your Mac.')
    expect(said).toEqual([])
    expect(seen.busy).toBe(false)
  } finally {
    for (const held of holds) held.resolve({ ok: true })
    await act(async () => root.unmount())
    env.restore()
  }
})

test('the newest save queued before the sheet closes is still sent', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const drawn: string[] = []
  const holds: { resolve: (done: Written) => void }[] = []
  const send = (name: string) => () => {
    drawn.push(name)
    const held = Promise.withResolvers<Written>()
    holds.push(held)
    return held.promise
  }
  try {
    key = 'a'
    await act(async () => root.render(createElement(Harness)))
    await act(async () => seen.run(send('a1')))
    await act(async () => seen.run(send('a2')))
    expect(drawn).toEqual(['a1'])
    await act(async () => root.unmount())
    await act(async () => {
      holds[0]!.resolve({ ok: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(drawn).toEqual(['a1', 'a2'])
  } finally {
    for (const held of holds) held.resolve({ ok: true })
    await act(async () => root.unmount())
    env.restore()
  }
})

test('a refused slot stays refused after another slot queued behind it succeeds', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const holds: { resolve: (done: Written) => void }[] = []
  const send = () => {
    const held = Promise.withResolvers<Written>()
    holds.push(held)
    return held.promise
  }
  try {
    key = 'save-slots'
    await act(async () => root.render(createElement(Harness)))
    const run = seen.run as (
      write: () => Promise<Written>,
      then?: () => void,
      slot?: string,
    ) => void
    await act(async () => run(send, undefined, 'fallback'))
    await act(async () => run(send, undefined, 'primary'))
    await act(async () => {
      holds[0]!.resolve({ ok: false, message: 'Could not keep that model.' })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(seen.error).toBeNull()
    await act(async () => {
      holds[1]!.resolve({ ok: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(seen.error).toBe('Could not keep that model.')
    expect(seen.busy).toBe(false)
  } finally {
    for (const held of holds) held.resolve({ ok: true })
    await act(async () => root.unmount())
    env.restore()
  }
})
