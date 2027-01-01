import { expect, test } from 'bun:test'
import { refused_wait_ms, wait_for_change } from './http_wait'

test('a reader already gone reserves nothing', async () => {
  const gone = new AbortController()
  gone.abort()
  const watch = () => { throw Error('registered after disconnect') }
  await wait_for_change(gone.signal, { watch }, 1000)
})

for (const first of ['notify', 'abort', 'register', 'timer'] as const) {
  test(`a held read releases its one subscription when ${first} wins`, async () => {
    const gone = new AbortController()
    let released = 0
    let notify!: () => void
    const watch = (wake: () => void) => {
      notify = wake
      if (first === 'register') wake()
      return () => { released++ }
    }
    const waited = wait_for_change(gone.signal, { watch }, first === 'timer' ? 1 : 1000)
    if (first === 'notify') notify()
    if (first === 'abort') gone.abort()
    if (first !== 'timer') expect(released).toBe(1)
    const changed = first === 'notify' || first === 'register'
    expect(await waited).toBe(changed ? 'changed' : 'quiet')
    gone.abort()
    notify()
    expect(released).toBe(1)
  })
}

test('a full board releases the read without waiting for the long deadline', async () => {
  const { signal } = new AbortController()
  expect(await wait_for_change(signal, { watch: () => null }, 60_000)).toBe('refused')
}, 1000)

test('a reader a full board cannot hold asks again only after a pause', async () => {
  const { signal } = new AbortController()
  const began_ms = performance.now()
  for (let asked = 0; asked < 2; asked += 1) {
    expect(await wait_for_change(signal, { watch: () => null }, 60_000)).toBe('refused')
  }
  expect(performance.now() - began_ms).toBeGreaterThanOrEqual(2 * refused_wait_ms - 20)

  const leaving = new AbortController()
  const left = wait_for_change(leaving.signal, { watch: () => null }, 60_000)
  leaving.abort()
  expect(await left).toBe('quiet')
})
