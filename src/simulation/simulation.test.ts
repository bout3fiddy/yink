// What makes the simulation worth its runs: a seed gives the same run again, a fault in Yink is
// noticed, and what is left when its run is cut short still shows it.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { runs_try, steps_count, type Asked, type Came } from './runs_tried'
import { texts_make, type Texts } from './yink/install'
import { root } from './yink/version'

// Packing Yink alone takes longer than the usual five seconds on a computer with much to do.
const test_ms_max = 120_000
const seeds_max = 12
const asked = (yink: string, seed: number, cut: string | null = null): Asked =>
  ({ yink, seed, cut })

test('a seed gives the same run again, with Yink packed anew', async () => {
  const yinks = { one: await texts_make(), other: await texts_make() }
  const came = new Map<string, Came>()
  await runs_try(yinks, [asked('one', 2), asked('other', 2), asked('one', 3), asked('other', 3)],
    ({ yink, seed }, told) => void came.set(`${yink} ${seed}`, told))
  expect(came.get('other 2')).toEqual(came.get('one 2')!)
  expect(came.get('other 3')).toEqual(came.get('one 3')!)
  expect(came.get('one 3')!.trace).not.toEqual(came.get('one 2')!.trace)
}, test_ms_max)

// Yink with a plain fault: an answer of an agent is shown, and never written to the disk.
function forgetful(): Promise<Texts> {
  const file = 'src/server/board_events.ts'
  const source = fs.readFileSync(path.join(root, file), 'utf8')
  const saving = 'this.disk.journal_write(state, encoded, approval)'
  assert(source.split(saving).length === 2, 'a board saves what is asked and answered in one place')
  const never = `if (!next.some(({ state }) => terminal(state))) ${saving}`
  return texts_make(new Map([[file, source.replace(saving, never)]]))
}

test('a fault in Yink is noticed, also by the few steps it needs', async () => {
  const yinks = { right: await texts_make(), wrong: await forgetful() }
  const keys = new Map<string, readonly string[]>()
  let noticed: Asked | null = null
  // One seed after another until one notices it. The first is left out: its run is a long one.
  function* seeds() {
    for (let seed = 2; seed <= seeds_max && noticed === null; seed += 1) {
      yield asked('right', seed)
      yield asked('wrong', seed)
    }
  }
  await runs_try(yinks, seeds(), ({ yink, seed }, came) => {
    keys.set(`${yink} ${seed}`, came.keys)
    const right = keys.get(`right ${seed}`)
    const key = right && keys.get(`wrong ${seed}`)?.find((one) => !right.includes(one))
    if (key !== undefined) noticed ??= asked('wrong', seed, key)
  })
  assert(noticed !== null, `one of ${seeds_max} runs notices it`)
  const { cut } = noticed as Asked
  await runs_try(yinks, [noticed], (_, came) => {
    expect(came.steps_count).toBeLessThan(steps_count)
    expect(came.keys).toContain(cut!)
  })
  expect.assertions(2)
}, test_ms_max)
