// Every address of the board is asked by somebody in a run, or is left out for a given reason.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { packs_make } from '../../yink/install'
import { addresses_asked, addresses_left, addresses_uncovered } from './addresses'

// Yink is built for it first.
const built_ms_max = 60_000
test('every address of the board is asked, or left out with a reason', async () => {
  const { command } = await packs_make()
  expect(addresses_uncovered(command.text)).toEqual([])
  for (const [address, reason] of Object.entries(addresses_left)) {
    expect(addresses_asked).not.toHaveProperty([address])
    expect(reason.length).toBeGreaterThan(20)
  }
}, built_ms_max)

test('the file that is said to ask for an address is there', () => {
  for (const file of new Set(Object.values(addresses_asked))) {
    expect(fs.existsSync(path.join(import.meta.dir, '..', file))).toBe(true)
  }
})
