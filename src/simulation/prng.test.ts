import { expect, test } from 'bun:test'
import { Prng } from './prng'

// A fixed past run catches a change shared by the scalar and bulk paths.
test('a large simulated body and the choice that follows still replay', () => {
  const rng = new Prng(0xffffffff)
  const body = new Uint8Array(300_000)
  rng.fill_bytes(body)
  const digest = new Bun.CryptoHasher('sha256').update(body).digest('hex')
  expect(digest).toBe('f2c4544a74b1b0cfddee0778ee3194d7df04b29b3a316a56b8c23b0bb61eb15d')
  expect(rng.fraction() * 0x1_0000_0000).toBe(1663079545)
})

test('filling bytes reproduces past payloads and every subsequent random choice', () => {
  for (const seed of [0, 1, 0x7fffffff, 0xffffffff]) {
    const before = new Prng(seed)
    const after = new Prng(seed)
    for (const count of [0, 1, 31, 300_000]) {
      const expected = new Uint8Array(count + 2)
      const bytes = new Uint8Array(count + 2)
      after.fill_bytes(bytes.subarray(1, count + 1))
      for (let i = 1; i <= count; i++) expected[i] = before.below(256)
      expect(Buffer.compare(bytes, expected)).toBe(0)
      expect(after.fraction()).toBe(before.fraction())
    }
  }
})
