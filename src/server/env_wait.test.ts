import { afterEach, expect, test } from 'bun:test'
import { env_ms } from './env_wait'

const name = 'TLDRAW_SYNC_PAGE_IDLE_MS'
afterEach(() => void delete process.env[name])

test('a wait is as it was unless a whole number within its bound is asked for', () => {
  const read = () => env_ms(name, 20_000, 6_000)
  expect(read()).toBe(20_000)
  const refused = ['', '0', '5999', '-9000', '9e3', '9000.5', ' 9000', '9000ms', '9'.repeat(13)]
  for (const bad of refused) {
    process.env[name] = bad
    expect(read()).toBe(20_000)
  }
  for (const good of ['6000', '9000']) {
    process.env[name] = good
    expect(read()).toBe(Number(good))
  }
})
