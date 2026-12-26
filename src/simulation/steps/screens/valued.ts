// What stands somewhere between two ends, such as a divider or a slider: a key of the arrows moves
// it, the opposite key brings it back, and it never says that it is past its ends.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import type { World } from '../../world/world'
import { answer_ms_max, rest, unmarked } from './conventions'
import { until } from './pages'

const valued = '[role="separator"][aria-valuenow],[role="slider"][aria-valuenow]'
const [sideways, upright] = [['ArrowRight', 'ArrowLeft'], ['ArrowUp', 'ArrowDown']] as const
// A line that stands is moved to its sides, and one that lies up and down. A slider takes both.
const ways_of = (one: Element) => one.getAttribute('role') === 'slider' ? [sideways, upright]
  : [one.getAttribute('aria-orientation') === 'vertical' ? sideways : upright]

const number_of = (one: Element, name: string): number | null => {
  const said = one.getAttribute(name)
  return said === null || said.trim() === '' ? null : Number(said)
}

export async function valued_check(world: World, prng: Prng, page: Page): Promise<void> {
  const hand = new Hand(world, page)
  const all = hand.pressables().filter((one) => one.matches(valued))
  if (all.length === 0) return
  const one = pick(prng, all) as HTMLElement
  const label = unmarked(one)
  const now = () => number_of(one, 'aria-valuenow')
  const find = (rule: string, words: string, detail: string): void => {
    world.finding('a page does what it says', `${rule}: ${label}`, words,
      `${detail}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
  }
  const [least, most] = [number_of(one, 'aria-valuemin'), number_of(one, 'aria-valuemax')]
  const within = (value: number | null) => value !== null && !Number.isNaN(value) &&
    (least === null || value >= least) && (most === null || value <= most)
  await rest(world, page)
  if (page.program.gone || !one.isConnected) return
  const was = now()
  if (!within(was)) return find('past its ends', `${label} is at ${was}, past its ends.`,
    `from ${least} to ${most}`)
  if (least === most) return
  const keys = new Keys(hand)
  const [there, back] = pick(prng, ways_of(one))
  world.note(`${page.device.name}, page ${page.number}: moves ${label} by ${there}`)
  await hand.act(() => one.focus())
  const pressed = async (key: string) => {
    const before = now()
    await keys.key(key)
    await until(world, () => page.program.gone || !one.isConnected || now() !== before,
      answer_ms_max)
    return page.program.gone || !one.isConnected ? null : now()
  }
  const [first, second] = [await pressed(there), await pressed(back)]
  if (first === null || second === null) return
  for (const value of [first, second]) {
    if (!within(value)) find('past its ends', `${label} is at ${value}, past its ends.`,
      `from ${least} to ${most}`)
  }
  // At one of its ends the first key moves nothing, and the second away from there.
  if (first === was) {
    if (second === was) find('does not move', `No key of the arrows moves ${label}.`, `at ${was}`)
  } else if (second !== was) {
    find('not back again', `${label} is not brought back by the opposite key.`,
      `was ${was}, after ${there} ${first}, after ${back} ${second}`)
  }
}
