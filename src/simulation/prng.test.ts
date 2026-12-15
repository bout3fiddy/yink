import { expect, test } from 'bun:test'
import { Prng } from './prng'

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
