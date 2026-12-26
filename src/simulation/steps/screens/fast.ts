// Several presses within a second or two, by whatever a person has at hand: fingers, a Pencil, the
// keyboard and the pad beside it. Some of them are meant as a press and some are not, and what each
// has to count for is a rule of its own: one press counts once, on what was pressed.

import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { type Finger, Hand, type Pointer } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import { controls, type Miss } from '../../screen/taps'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { at_page, label_of, line_some, pointer_some } from './hands'

const gap_least_ms = 20
const gap_most_ms = 400

export function press_missed(page: Page, { words, what, fault, name, log }: Miss): void {
  const { world, device } = page
  const more = what === 'counts for nothing' ? 'the rest keeps working'
    : what === 'does nothing' ? 'a page does what it says' : 'every request is done once'
  world.finding(more, `${words} ${what}: ${fault}`, `${words} ${what} (${fault}).`,
    `${device.name}, page ${page.number}, ${page.entry.url}\non ${name}\n${log}`)
}

type Given = { world: World; prng: Prng; page: Page; hand: Hand; on: Element }
const brief = (prng: Prng) => prng.between(20, 180)
const gap = (prng: Prng) => prng.between(gap_least_ms, gap_most_ms)

const tap = ({ prng, page, hand, on }: Given, kind = pointer_some(page, prng)) =>
  hand.press(on, kind, brief(prng))

// Another finger, the palm or the Pencil lies somewhere, best on a film, while they press.
async function tap_beside(given: Given): Promise<void> {
  const { prng, page, hand, world } = given
  const films = [...hand.document.querySelectorAll('video')]
  const place = films.length > 0 && prng.chance(0.5) ? pick(prng, films)
    : hand.canvas() ?? hand.document.body
  const kinds: Pointer[] = page.device.browser.kind === 'ipad' ? ['touch', 'touch', 'pen', 'mouse']
    : ['touch']
  const at = { x: prng.between(5, page.device.size.width - 5), y: prng.between(200, 700) }
  const other = hand.finger(pick(prng, kinds), place, at)
  if (!(await other.down())) return
  await settled(world, gap(prng))
  await tap(given, 'touch')
  await settled(world, gap(prng))
  await other.up()
}

// The system takes the touch, or the page goes out of sight or loses the keyboard under it.
async function broken_off({ world, prng, page, hand, on }: Given): Promise<void> {
  const finger = hand.finger('touch', on, hand.middle(on))
  if (!(await finger.down())) return
  await settled(world, brief(prng))
  const how = pick(prng, ['cancel', 'scroll', 'sight', 'focus'] as const)
  if (how === 'cancel') return void await finger.cancel()
  if (how === 'scroll') return void await finger.cancel(gap(prng))
  const { window, device } = page
  const tell = (name: string) => void window.dispatchEvent(new window.Event(name))
  await hand.act(() => {
    finger.broken(how === 'sight' ? 'out of sight meanwhile' : 'out of focus meanwhile')
    if (how === 'focus') tell('blur')
  })
  if (how === 'sight') device.awake_set(false)
  await settled(world, gap(prng))
  if (how === 'focus') await hand.act(() => tell('focus'))
  await finger.up()
}

async function dragged({ prng, page, hand, on }: Given): Promise<void> {
  const line = line_some(prng, hand.middle(on), prng.between(60, 400), prng.between(4, 12))
  const back = prng.chance(0.2) ? line.slice().reverse() : []
  const fingers: Finger[] = await hand.draw(pointer_some(page, prng), on, [[...line, ...back]]) ??
    []
  for (const finger of fingers) await finger.up()
}

async function by_key({ prng, hand, on }: Given): Promise<void> {
  const there = await hand.act(() => (on as HTMLElement).focus())
  if (there) await new Keys(hand).key(pick(prng, ['Enter', ' ']))
}

const ways: Readonly<Record<string, readonly [number, (given: Given) => Promise<unknown>]>> = {
  tap: [8, tap], 'tap beside another finger': [2, tap_beside], 'touch broken off': [2, broken_off],
  drag: [2, dragged], key: [1.5, by_key], mouse: [1.5, (given) => tap(given, 'mouse')],
}
const by_hand_only = new Set(['tap', 'drag', 'key', 'mouse'])

export async function pressed_fast(world: World, prng: Prng, page: Page): Promise<void> {
  const hand = new Hand(world, page)
  const some = () => {
    const all = hand.pressables().filter((one) => one.matches(controls))
    return all.length === 0 ? null : pick(prng, all)
  }
  let on = some()
  const count = prng.between(2, 7)
  for (let at = 0; at < count && on !== null && !page.program.gone; at += 1) {
    // Mostly the same again, as people do with what does not answer at once.
    if (at > 0 && (prng.chance(0.35) || !on.isConnected)) on = some()
    if (on === null) return
    const way = pick_weighted(prng, Object.entries(ways)
      .filter(([name]) => page.device.touch || by_hand_only.has(name))
      .map(([name, [weight]]) => [name, weight]))
    world.note(`${page.device.name}, page ${page.number}: ${way}, on ${label_of(on)}`)
    await ways[way]![1]({ world, prng, page, hand, on })
    await settled(world, gap(prng))
  }
}

const fast: Step = {
  name: 'somebody presses many times in a second', weight: 4,
  run: at_page(async (world, prng, page) => {
    await pressed_fast(world, prng, page)
    // Nothing else touches it until it is plain what came of that.
    await settled(world, prng.chance(0.7) ? 3000 : 0)
  }),
}

export const fast_steps: readonly Step[] = [fast]
