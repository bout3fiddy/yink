// What fingers do on every control of the screen without meaning to press it: they come in from
// the side, begin beside it and lift there, are joined by a second one, or are taken away by the
// system. All of that together changes nothing. Then what is a press, though not a plain one:
// each counts once at most, for what is under the finger, and what moved with it is back.

import { pick } from '../../outside/chance'
import type { Finger, Point } from '../../screen/finger'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { mixed } from './scripts_any'
import { rest, unmarked } from './conventions'
import { page_calm, path_some, until } from './pages'

const controls_max = 30
const pressed_max = 5
const rounds = 3
const rest_ms = 700
const looks_alone = 8

type Side = readonly [number, number]
const sides: readonly Side[] = [[-1, 0], [1, 0], [0, -1], [0, 1]]

class Fingers {
  readonly hand: Hand
  constructor(readonly world: World, readonly prng: Prng, readonly page: Page) {
    this.hand = new Hand(world, page)
  }

  get gone(): boolean {
    return this.page.program.gone || this.page.closed
  }

  // A point so far outside a control, on one side of it.
  beside(one: Element, [dx, dy]: Side, far: number): Point {
    const { left, top, width, height } = one.getBoundingClientRect()
    return { x: Math.round(left + width / 2 + dx * (width / 2 + far)),
      y: Math.round(top + height / 2 + dy * (height / 2 + far)) }
  }

  // What is under a point, unless that is the control or something else to be pressed.
  plain_at(at: Point, one: Element): Element | null {
    const under = this.hand.document.elementFromPoint(at.x, at.y)
    const { width, height } = this.page.device.size
    const inside = at.x > 0 && at.y > 0 && at.x < width && at.y < height
    if (!inside || under === null || one.contains(under) || under.contains(one) &&
      under.matches(alive)) return null
    return under.closest(alive) === null ? under : null
  }
}
// What answers a finger by itself.
const alive = 'button,a[href],input,textarea,select,summary,[role="button"],[role="tab"],' +
  '[role="separator"],[role="slider"],[tabindex="0"],.tl-container,[contenteditable="true"],label'

type Idle = (it: Fingers, one: Element) => Promise<boolean>
const down_at = async (it: Fingers, on: Element, at: Point): Promise<Finger | null> => {
  const finger = it.hand.finger('touch', on, at)
  if (await finger.down()) return finger
  finger.lost()
  return null
}

// None of these is a press. Each says whether it could be made here.
const idle: Readonly<Record<string, Idle>> = {
  'comes in from the side': async (it, one) => {
    const from = it.beside(one, pick(it.prng, sides), it.prng.between(12, 40))
    const on = it.plain_at(from, one)
    const finger = on === null ? null : await down_at(it, on, from)
    if (finger === null) return false
    await finger.move(it.hand.middle(one))
    await it.hand.wait(30)
    return finger.up()
  },
  'begins and ends beside it': async (it, one) => {
    const from = it.beside(one, pick(it.prng, sides), it.prng.between(14, 30))
    const on = it.plain_at(from, one)
    const finger = on === null ? null : await down_at(it, on, from)
    if (finger === null) return false
    await it.hand.wait(60)
    return finger.up()
  },
  'is taken away by the system': async (it, one) => {
    const finger = await down_at(it, one, it.hand.middle(one))
    if (finger === null) return false
    await it.hand.wait(it.prng.between(20, 200))
    return finger.cancel()
  },
  'goes away and is lifted elsewhere': async (it, one) => {
    const finger = await down_at(it, one, it.hand.middle(one))
    if (finger === null) return false
    const [dx, dy] = pick(it.prng, sides)
    const { x, y } = finger.at
    for (const part of [0.5, 1]) {
      await it.hand.wait(16)
      await finger.move({ x: x + dx * part * 60, y: y + dy * part * 60 })
    }
    return finger.up()
  },
}

// These may be taken for a press, once, or for none.
const presses: Readonly<Record<string, Idle>> = {
  'goes away and comes back': async (it, one) => {
    const finger = await down_at(it, one, it.hand.middle(one))
    if (finger === null) return false
    const [dx, dy] = pick(it.prng, sides)
    const { x, y } = finger.at
    for (const part of [0.5, 1, 0.5, 0]) {
      await it.hand.wait(16)
      await finger.move({ x: x + dx * part * 50, y: y + dy * part * 50 })
    }
    return finger.up()
  },
  'stays long': async (it, one) => {
    const finger = await down_at(it, one, it.hand.middle(one))
    if (finger === null) return false
    await it.hand.wait(it.prng.between(500, 1200))
    return finger.up()
  },
  'is joined by a second one': async (it, one) => {
    const finger = await down_at(it, one, it.hand.middle(one))
    if (finger === null) return false
    const canvas = it.hand.canvas() ?? it.hand.document.body
    const other = await down_at(it, canvas, it.hand.middle(canvas))
    await it.hand.wait(60)
    const [first, last] = it.prng.chance(0.5) ? [finger, other] : [other, finger]
    await first?.up()
    await last?.up()
    return true
  },
}

// Where a part was moved by a finger, it says so itself.
const placed = (hand: Hand): Map<Element, string> => {
  const own = ['transform', 'translate', 'top', 'left', 'height']
  return new Map([...hand.document.querySelectorAll('[style]')]
    .filter((one) => one.closest('.tl-container') === null).map((one) =>
      [one, own.map((name) => (one as HTMLElement).style?.getPropertyValue(name)).join(' ')]))
}
const moved_from = (was: ReadonlyMap<Element, string>, is: ReadonlyMap<Element, string>) =>
  [...was].filter(([one, place]) => one.isConnected && is.get(one) !== undefined &&
    is.get(one) !== place).map(([one, place]) => `${unmarked(one)}: ${place} is ${is.get(one)}`)

type State = { readonly text: string; readonly url: string; readonly asked: number }
async function state_of(it: Fingers): Promise<State> {
  const text = await rest(it.world, it.page)
  return { text, url: it.page.entry.url, asked: it.page.opened_count }
}

const controls_of = ({ prng, hand }: Fingers): Element[] =>
  mixed(prng, hand.pressables().filter((one) => one.closest('.tl-canvas') === null))

// Tries them one after another, and looks once at the end. Where something came of it, each is
// tried by itself again, until the one is found that does it.
async function idle_all(it: Fingers): Promise<void> {
  const { world, prng, page } = it
  const before = await state_of(it)
  const places = placed(it.hand)
  const tried: [string, Element][] = []
  for (const one of controls_of(it).slice(0, controls_max)) {
    if (it.gone || !one.isConnected || page.entry.url !== before.url) break
    const how = pick(prng, Object.keys(idle))
    if (await idle[how]!(it, one)) tried.push([how, one])
    await it.hand.wait(20)
  }
  await settled(world, rest_ms)
  if (it.gone) return
  world.note(`${page.device.name}, page ${page.number}: ${tried.length} touches that press nothing`)
  const after = await state_of(it)
  const moved = moved_from(places, placed(it.hand))
  if (after.text === before.text && after.url === before.url && moved.length === 0) return
  for (const [how, one] of tried) {
    if (it.gone || !it.hand.pressables().includes(one)) continue
    const once = await looked(it, how, one)
    // What comes by itself comes without a finger too, and not each time there is one.
    if (once === null || await stirs(it, one)) continue
    if (it.gone || !it.hand.pressables().includes(one)) return
    if (await looked(it, how, one) === null || it.gone) continue
    return told(it, how, one, once)
  }
}

// Whether something goes on there by itself, as on a page that listens and sends what it heard.
// Now and then nothing comes for a moment, so it is looked at for some ten seconds.
async function stirs(it: Fingers, one: Element): Promise<boolean> {
  for (let look = 0; look < looks_alone && !it.gone; look += 1) {
    if (await looked(it, null, one) !== null) return true
  }
  return false
}

type Seen = { readonly was: State; readonly is: State; readonly back: string | undefined }

// What is otherwise after a touch, or after as long without one.
async function looked(it: Fingers, how: string | null, one: Element): Promise<Seen | null> {
  const was = await state_of(it)
  const stood = placed(it.hand)
  if (how !== null) await idle[how]!(it, one)
  await settled(it.world, rest_ms)
  if (it.gone) return null
  const is = await state_of(it)
  const [back] = moved_from(stood, placed(it.hand))
  return is.text === was.text && is.url === was.url && back === undefined ? null : { was, is, back }
}

function told(
  { world, page }: Fingers, how: string, one: Element, { was, is, back }: Seen,
): void {
  const what = back !== undefined && is.text === was.text ? 'something is not back at its place'
    : 'something is done'
  world.finding('a page does what it says', `a finger ${how}, and ${what}: ${unmarked(one)}`,
    `A finger ${how} (${unmarked(one)}), which is no press, and ${what}.`,
    `${back ?? ''}\nwas: ${was.url} ${was.text.slice(0, 900)}\nis:  ${is.url} ${
      is.text.slice(0, 900)}\n${page.device.name}, page ${page.number}`)
}

// How often each control was told of a click meanwhile.
function clicks_heard(page: Page): { readonly counts: Map<Element, number>; stop(): void } {
  const { window } = page
  const counts = new Map<Element, number>()
  const heard = (event: Event) => {
    const one = (event.target as Element | null)?.closest?.(alive) ?? null
    if (one !== null) counts.set(one, (counts.get(one) ?? 0) + 1)
  }
  window.document.addEventListener('click', heard as never)
  return { counts, stop: () => window.document.removeEventListener('click', heard as never) }
}

async function presses_all(it: Fingers): Promise<void> {
  const { world, prng, page, hand } = it
  for (let count = 0; count < pressed_max && !it.gone; count += 1) {
    const [one] = controls_of(it)
    if (one === undefined) return
    const label = unmarked(one)
    const how = pick(prng, Object.keys(presses))
    const heard = clicks_heard(page)
    const places = placed(hand)
    await presses[how]!(it, one)
    await settled(world, rest_ms)
    heard.stop()
    world.note(`${page.device.name}, page ${page.number}: a finger ${how} on ${label}`)
    if (it.gone) return
    const wrong = [...heard.counts].filter(([other, times]) => times > 1 || !one.contains(other) &&
      !other.contains(one))
    if (wrong.length > 0) {
      world.finding('a page does what it says', `a finger ${how}, and more is pressed: ${label}`,
        `A finger ${how} on ${label}, and that counts more than once, or for something else.`,
        `${wrong.map(([other, times]) => `${unmarked(other)}: ${times}`).join('\n')}\n${
          page.device.name}, page ${page.number}, ${page.entry.url}`)
    }
    if (!one.isConnected) continue
    await until(world, () => it.gone || moved_from(places, placed(hand)).length === 0, 2000)
  }
}

const does_all: Step = {
  name: 'a finger does all fingers do, on each control', weight: 2, calm: 4,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, () => true,
      () => path_some(world, prng), ({ touch }) => touch)
    if (page === null) return
    page.device.hand = true
    try {
      const it = new Fingers(world, prng, page)
      for (let round = 0; round < rounds && !it.gone; round += 1) {
        await idle_all(it)
        await presses_all(it)
      }
    } finally {
      page.device.hand = false
    }
  },
}

export const finger_steps: readonly Step[] = [does_all]
