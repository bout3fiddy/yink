// What anybody expects of any page, whoever made it: a control does what it says of itself, a
// second press brings back what was there before, what opened over the page goes away again, and
// nothing is shown that only a program would write.

import { ledger_of } from '../../agents/ledger'
import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import { settled } from '../../world/run'
import { by_program } from '../../world/words'
import type { World } from '../../world/world'
import { fresh_open, still } from './fresh'
import { label_of } from './hands'
import { kept_check, kept_now } from './kept'
import { held_by, held_more, type Held } from './left_behind'
import { until } from './pages'
import { shown_read } from './shown'

// What a control can say of itself, in the order in which it counts where there are several.
const states = ['aria-expanded', 'aria-checked', 'aria-selected', 'aria-pressed'] as const
type State = typeof states[number]

// These run what somebody wrote for the board, which may end at once, or do more when held, or
// answer an agent.
const does_more = '.scripts__marker,[aria-description*="old to "],[aria-label^="Yes: "],' +
  '[aria-label^="No: "]'
const over = '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"],' +
  '[aria-modal="true"],dialog[open]'
const goes = /^(close|cancel|dismiss|not now)\b/i
const look_ms = 250
const rest_ms_max = 5000
export const answer_ms_max = 6000

export const unmarked = (one: Element) => label_of(one).replace(/zq\w+/g, '…')
const name_of = (one: Element) => (one.getAttribute('aria-label') ?? one.textContent ?? '').trim()

const state_of = (one: Element): State | null =>
  states.find((name) => /^(true|false)$/.test(one.getAttribute(name) ?? '')) ?? null

// Those of which one is chosen, or that stand together and say the same of themselves.
function group_of(one: Element, state: State): Element[] {
  const box = one.closest('[role="radiogroup"],[role="tablist"],[role="menu"]') ?? one.parentElement
  return [...box?.querySelectorAll(`[${state}]`) ?? []].filter((other) =>
    other.getAttribute('role') === one.getAttribute('role'))
}
const one_of = /^(radio|tab|menuitemradio)$/
const one_only = (one: Element) => one_of.test(one.getAttribute('role') ?? '')

export const text_now = (page: Page) => shown_read(page).text

// Until the page says the same twice.
export async function rest(world: World, page: Page): Promise<string> {
  let last = ''
  await until(world, () => page.program.gone, 1)
  for (let waited = 0; waited < rest_ms_max && !page.program.gone; waited += look_ms) {
    const now = text_now(page)
    if (now === last) return now
    last = now
    await settled(world, look_ms)
  }
  return last
}

type Way = 'press' | 'key'
type Undo = 'Escape' | 'end' | 'again' | 'beside'

// One try of one control on one page.
export class Try {
  readonly hand: Hand
  readonly state: State
  readonly label: string
  // How it was undone, in words, and by which way, to undo it the same way again.
  by = 'a second press'
  how: Undo | null = null
  // What else was open before it was pressed.
  readonly beside: string

  constructor(
    readonly world: World, readonly page: Page, readonly one: Element, readonly way: Way,
  ) {
    this.hand = new Hand(world, page)
    this.beside = lying(this.hand)
    this.state = state_of(one)!
    this.label = unmarked(one)
  }

  get gone(): boolean {
    return this.page.program.gone
  }

  get says(): boolean {
    return this.one.getAttribute(this.state) === 'true'
  }

  // Whether it stands there to be pressed, with nothing over it. One that is called something else
  // now is another control in the same place.
  get there(): boolean {
    return this.one.isConnected && unmarked(this.one) === this.label &&
      this.hand.pressables().includes(this.one)
  }

  // Whether something on another page is the same control.
  same(other: Element): boolean {
    return unmarked(other) === this.label && other.hasAttribute(this.state)
  }

  // With a finger or a mouse, or with the keyboard, as some do.
  async press(one: Element): Promise<void> {
    const { world, page, hand } = this
    if (this.way === 'press') {
      await hand.press(one, page.device.touch ? 'touch' : 'mouse')
    } else {
      await hand.act(() => (one as HTMLElement).focus())
      await new Keys(hand).key('Enter')
    }
    await settled(world, look_ms)
  }

  // With a finger or a mouse, which nobody can do by keys.
  async press_at(place: Element): Promise<void> {
    await this.hand.press(place, this.page.device.touch ? 'touch' : 'mouse')
    await settled(this.world, look_ms)
  }

  find(rule: string, words: string, detail: string): void {
    const { world, page, label } = this
    world.finding('a page does what it says', `${rule}: ${label}`, words,
      `${detail}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
  }

  // What lies over the page now, that was not there before.
  opened(before: ReadonlySet<Element>): Element | null {
    return over_all(this.hand).find((one) => !before.has(one)) ?? null
  }
}

// What is open at the side or over the page, for whoever reads the finding.
const sheets = '.ask-sheet,.bottom-sheet,dialog[open]'
export const lying = (hand: Hand): string => `also open: ${
  [...hand.document.querySelectorAll(`${sheets},.chat`)]
    .map((one) => one.getAttribute('class')).join(', ') || 'nothing'}`

const expanded = (hand: Hand): number =>
  hand.pressables().filter((one) => one.getAttribute('aria-expanded') === 'true').length

const over_all = (hand: Hand, what = over): Element[] => {
  const look = hand.look()
  return [...hand.document.querySelectorAll(what)].filter((one) => look.drawn(one))
}
const all_open = (hand: Hand): Element[] => over_all(hand, `${over},${sheets}`)

// Presses it, and looks whether what it says of itself is so. False when there is no more to see.
async function turned(it: Try, was: boolean, before: string): Promise<boolean> {
  const { world, page, one, state, label } = it
  const refused = page.refused_count
  await it.press(one)
  await until(world, () => it.gone || !it.there || it.says !== was, answer_ms_max)
  if (it.gone) return false
  const group = one.isConnected ? group_of(one, state) : []
  if (it.there && it.says === was && !(was && group.length > 1)) {
    // It may say why it cannot be, or have been refused by the computer.
    if (page.refused_count === refused && text_now(page) === before) {
      it.find('says the same', `A press on ${label} leaves ${state} at “${was}”.`, before)
    }
    return false
  }
  if (it.there && one_only(one) && it.says) {
    const chosen = group.filter((other) => other.getAttribute(state) === 'true')
    if (chosen.length !== 1) {
      it.find('several chosen', `Of the choices around ${label}, ${chosen.length} are chosen.`,
        group.map((other) => `${label_of(other)} ${other.getAttribute(state)}`).join('\n'))
    }
  }
  return true
}

// Where whoever is done with what lies over the page presses: on the shade behind it, or, beside a
// menu, where there is nothing else to be pressed.
function beside(hand: Hand, box: Element, prng: Prng): Element | null {
  const shade = hand.shades().at(-1)
  if (shade !== undefined || !box.matches('[role="menu"],[role="listbox"]')) return shade ?? null
  const all = hand.pressables()
  const look = hand.look()
  const plain = hand.drawn(null).filter((one) => /^(H[1-3]|P)$/.test(one.tagName) &&
    !box.contains(one) && !look.read_out_only(one) && !all.some((other) => other.contains(one)))
  return plain.length === 0 ? null : pick(prng, plain)
}

// Away again: by the key for it, by what closes it, or by the same control.
async function closed(it: Try, prng: Prng, before: ReadonlySet<Element>): Promise<boolean> {
  const { world, hand, one } = it
  const box = it.opened(before)
  const still = () => !it.gone && box !== null && box.isConnected && hand.look().drawn(box)
  if (box !== null) {
    const ends = hand.pressables().filter((other) => box.contains(other) &&
      goes.test(name_of(other)))
    const place = beside(hand, box, prng)
    // Nobody finds that key on a phone.
    const phone = it.page.device.browser.kind === 'phone'
    const ways: [Undo, number][] = [['Escape', phone ? 0 : 2], ['end', ends.length === 0 ? 0 : 2],
      ['again', it.there ? 1 : 0], ['beside', place === null ? 0 : 2]]
    if (ways.every(([way, weight]) => weight === 0 || (it.how ?? way) !== way)) return false
    const how = it.how ?? pick_weighted(prng, ways)
    it.how = how
    if (how === 'Escape') it.by = 'the key Escape'
    if (how === 'end') it.by = unmarked(ends[0]!)
    if (how === 'beside') it.by = 'a press beside it'
    if (how === 'again') await it.press(one)
    else if (how === 'end') await it.press(ends[0]!)
    else if (how === 'beside') await it.press_at(place!)
    else await new Keys(hand).key('Escape')
    await until(world, () => !still(), answer_ms_max)
    if (still()) {
      it.find(`stays open by ${it.by}`, `What ${it.label} opened does not go away by ${it.by}.`,
        `${it.beside}\n${(box.textContent ?? '').slice(0, 800)}`)
      return false
    }
  } else if (it.there) await it.press(one)
  else return false
  return !it.gone
}

// Presses a control and undoes it, and looks whether the page is as it was.
async function control_try(
  world: World, prng: Prng, page: Page, one: Element, way: Way,
): Promise<void> {
  const it = new Try(world, page, one, way)
  const { state, hand, label } = it
  const before = await rest(world, page)
  if (it.gone || !it.there) return
  const was = it.says
  const others = new Set(over_all(hand))
  const lay_open = all_open(hand)
  const open = expanded(hand)
  const held = held_by(world, page)
  const kept = kept_now(page)
  const { requests } = ledger_of(world)
  const sent = requests.length
  const chosen = group_of(one, state).find((other) => other !== one &&
    other.getAttribute(state) === 'true')
  world.note(`${page.device.name}, page ${page.number}: tries ${label} by ${way}`)
  if (!(await turned(it, was, before))) return
  await rest(world, page)
  if (it.gone) return
  const kept_then = kept_now(page)
  if (state === 'aria-expanded') {
    if (!(await closed(it, prng, others))) return
  } else if (!it.there) return
  else if (it.says !== was) {
    await it.press(one_only(one) && chosen?.isConnected ? chosen : one)
  }
  await until(world, () => it.gone || (it.there && it.says === was), answer_ms_max)
  if (it.gone || !it.there || it.says !== was) return
  await keyboard_check(it)
  await kept_check(it, kept, kept_then)
  if (it.gone || !it.there || it.says !== was) return
  // What was put away and is opened again may begin anew, as may what a tab leads to.
  if (was || one.getAttribute('role') === 'tab') return
  // Where one thing at a time is open, what it took the place of stays away, and so does what a
  // press beside it puts away.
  if (expanded(hand) < open || lay_open.some((box) => !all_open(hand).includes(box))) return
  await until(world, () => it.gone || text_now(page) === before, answer_ms_max)
  const after = it.gone ? before : text_now(page)
  // What was sent by it, such as a yes, cannot be taken back.
  if (requests.length > sent) return
  if (after !== before) return differs(it, before, after)
  if (state === 'aria-expanded') await left_check(it, prng, others, held)
}

// Whoever works by the keyboard goes on from where they were. A page that puts away what had the
// keyboard, and gives it to nothing else, sends them back to its beginning.
async function keyboard_check(it: Try): Promise<void> {
  const { world, page, way, how, label, by } = it
  // A press somewhere else takes the keyboard there.
  if (way !== 'key' || how === 'beside') return
  const { document } = it.hand
  const lost = () => [null, document.body].includes(document.activeElement as HTMLElement | null)
  if (await until(world, () => it.gone || !it.there || !lost(), answer_ms_max)) return
  it.find('loses the keyboard',
    `After ${label} was worked by the keyboard, and undone by ${by}, nothing has the keyboard.`,
    `${it.beside}\n${page.window.document.body.outerHTML.length} characters of page`)
}

const rounds = 2

// What it leaves behind, there is more of each time. The first time may have made something that
// is kept for the next.
async function left_check(
  it: Try, prng: Prng, others: ReadonlySet<Element>, before: Held,
): Promise<void> {
  const { world, page, one } = it
  const more = async (than: Held): Promise<string[]> => {
    let left: string[] = []
    await until(world, () => {
      left = it.gone ? [] : held_more(than, held_by(world, page))
      return left.length === 0
    }, answer_ms_max)
    return left
  }
  let left = await more(before)
  for (let round = 0; round < rounds && left.length > 0; round += 1) {
    const held = held_by(world, page)
    await it.press(one)
    await rest(world, page)
    if (it.gone || !it.there || !it.says || !(await closed(it, prng, others))) return
    await until(world, () => it.gone || (it.there && !it.says), answer_ms_max)
    if (it.gone || !it.there || it.says) return
    const again = await more(held)
    left = left.filter((name) => again.includes(name))
  }
  const [first] = left
  if (first === undefined) return
  const now = held_by(world, page)
  it.find(`leaves behind ${first}`,
    `Each time ${it.label} is opened, and closed by ${it.by}, more ${first} stay.`,
    left.map((name) => `${name}: ${now.get(name)}, before: ${before.get(name) ?? 0}`).join('\n'))
}

// Words that were there and are not, and that a page opened just now does show: what somebody else
// ended meanwhile is gone there too. What is said besides may tell what was done.
export async function differs(it: Try, before: string, after: string): Promise<void> {
  // The drawing library shows no drawing once its licence is over.
  if (it.page.window.document.querySelector(licence_over) !== null) return
  const [was, is] = [before, after].map((text) => text.replace(since_here, '').split(' ')) as
    [string[], string[]]
  let from = 0
  while (from < was.length && was[from] === is[from]) from += 1
  let to = 0
  while (to < was.length - from && to < is.length - from && was.at(-1 - to) === is.at(-1 - to)) {
    to += 1
  }
  const part = (all: string[]) => all.slice(from, all.length - to)
  const lost = part(was).filter((word) => word !== '' && !part(is).includes(word))
  if (lost.length === 0) return
  const fresh = await fresh_open(it.world, it.page)
  const other = fresh.shown?.page ?? null
  if (other !== null) await still(it.world, other)
  const there = new Set(other === null ? [] : text_now(other).split(' '))
  fresh.browser.program.finish({ code: 0, signal: null, error: null })
  if (it.gone || !lost.every((word) => there.has(word))) return
  // What came in its place came everywhere: it is somebody else's doing.
  const came = part(is).filter((word) => word !== '' && !part(was).includes(word))
  if (came.length > 0 && came.every((word) => there.has(word))) return
  const say = (all: string[]) => part(all).join(' ').slice(0, 600)
  it.find(`not the same again by ${it.by}`,
    `${it.label} was pressed, and undone by ${it.by}, and the page is not as it was.`,
    `${it.beside}\nwas: ${say(was)}\nis:  ${say(is)}`)
}

// What is new since this person was here last: a visit is counted for each page.
const since_here = /(Since|Nothing new since) you were here …?[^.]*\./g

const licence_over = '[data-testid="tl-license-expired"]'

const named_by = ['aria-label', 'title', 'placeholder', 'alt', 'aria-labelledby']
const must_be_named = 'button,a[href],[role="button"],[role="tab"],[role="menuitem"],' +
  '[role="switch"],[role="radio"],[role="checkbox"],textarea,input:not([type="hidden"])'

function unnamed(document: Document, one: Element): boolean {
  if ((one.textContent ?? '').trim() !== '') return false
  if (named_by.some((name) => (one.getAttribute(name) ?? '').trim() !== '')) return false
  if (one.querySelector('[aria-label],[title],[alt]:not([alt=""]),title') !== null) return false
  if (one.closest('label') !== null) return false
  return one.id === '' || document.querySelector(`label[for="${one.id}"]`) === null
}

// What can be seen of any page without touching it.
export function said_check(world: World, page: Page): void {
  const hand = new Hand(world, page)
  const { document } = hand
  const look = hand.look()
  const where = `${page.device.name}, page ${page.number}, ${page.entry.url}`
  const find = (rule: string, words: string, detail: string) =>
    world.finding('a page does what it says', rule, words, `${detail}\n${where}`)
  const { text } = shown_read(page)
  const [wrong] = by_program.exec(text) ?? []
  if (wrong !== undefined) {
    const at = text.indexOf(wrong)
    const around = text.slice(Math.max(0, at - 60), at + 60).replace(/zq\w+/g, '…')
    find(`shows ${wrong}`, `A page shows “${wrong}”: ${around}`, text.slice(0, 1500))
  }
  for (const one of document.querySelectorAll(must_be_named)) {
    if (one.closest('.tl-canvas') !== null || !look.pressed(one)) continue
    if (!unnamed(document, one) || look.covered_by(one) !== null) continue
    find(`without a name: ${unmarked(one)}`, `Nothing says what ${unmarked(one)} is for.`,
      one.outerHTML.slice(0, 600))
  }
  for (const name of ['aria-labelledby', 'aria-describedby', 'aria-controls'] as const) {
    for (const one of document.querySelectorAll(`[${name}]`)) {
      // What is closed need not be there.
      const shut = name === 'aria-controls' && one.getAttribute('aria-expanded') !== 'true' &&
        one.getAttribute('aria-selected') !== 'true'
      if (shut || !look.drawn(one)) continue
      const lost = one.getAttribute(name)!.split(/\s+/).filter((id) =>
        id !== '' && document.getElementById(id) === null)
      if (lost.length === 0) continue
      find(`names what is not there: ${name} of ${unmarked(one)}`,
        `${unmarked(one)} names “${lost[0]}” in ${name}, and nothing has that id.`,
        one.outerHTML.slice(0, 600))
    }
  }
}

const heads = 'h1,h2,h3,h4,h5,h6,[role="heading"],button,[role="button"]'
const things = 'img,canvas,video,audio,iframe,input,textarea,select,[contenteditable="true"]'

// What was opened over the page holds more than its name and a way to put it away again.
async function empty_check(world: World, page: Page): Promise<void> {
  const hand = new Hand(world, page)
  const bare = (): Element | null => over_all(hand, 'dialog[open],[role="dialog"]').find((box) => {
    const look = hand.look()
    if ([...box.querySelectorAll(things)].some((one) => look.drawn(one))) return false
    if (hand.pressables().filter((one) => box.contains(one)).length > 1) return false
    const rest_of = box.cloneNode(true) as Element
    for (const one of rest_of.querySelectorAll(heads)) one.remove()
    return (rest_of.textContent ?? '').trim() === ''
  }) ?? null
  if (await until(world, () => page.program.gone || bare() === null, answer_ms_max)) return
  const box = bare()
  if (page.program.gone || box === null) return
  world.finding('a page does what it says', `opens with nothing in it: ${unmarked(box)}`,
    `${unmarked(box)} opens over the page and shows nothing but its name.`,
    `${box.outerHTML.slice(0, 800)}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
}

// Holds none of the things a part of a page is there for, only its own name.
function bare(hand: Hand, box: Element): boolean {
  const look = hand.look()
  if ([...box.querySelectorAll(things)].some((one) => look.drawn(one))) return false
  const rest_of = box.cloneNode(true) as Element
  for (const one of rest_of.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')) one.remove()
  return (rest_of.textContent ?? '').trim() === '' && rest_of.querySelector('button,svg') === null
}

// What lies over the whole page has the keyboard, wherever in it: else who works by it is left
// behind what they see. And a part with a name of its own has something in it. `lived`: people
// were at the page, and a press beside the controls takes the keyboard from all of them.
export async function parts_check(world: World, page: Page, lived: boolean): Promise<void> {
  const hand = new Hand(world, page)
  const { document } = hand
  const outside = (): Element | null => {
    const front = hand.front()
    return lived || front === null || front.contains(document.activeElement) ? null : front
  }
  const empty = (): Element | null => {
    const look = hand.look()
    return [...document.querySelectorAll('section,[role="region"],[role="group"]')].find((one) =>
      one.closest('.tl-canvas') === null && look.drawn(one) &&
      one.querySelector('h1,h2,h3,h4,h5,h6') !== null && bare(hand, one)) ?? null
  }
  const well = () => page.program.gone || outside() === null && empty() === null
  if (await until(world, well, answer_ms_max)) return
  const [front, part] = [outside(), empty()]
  const where = `${page.device.name}, page ${page.number}, ${page.entry.url}`
  if (front !== null) {
    world.finding('a page does what it says', `has not the keyboard: ${unmarked(front)}`,
      `${unmarked(front)} lies over the page, and the keyboard is not in it.`,
      `it is on: ${document.activeElement?.outerHTML.slice(0, 300)}\n${where}`)
  }
  if (part !== null) {
    world.finding('a page does what it says', `a part with nothing in it: ${unmarked(part)}`,
      `A part of the page has a name and nothing in it: ${unmarked(part)}.`,
      `${part.outerHTML.slice(0, 600)}\n${where}`)
  }
}

// Which controls were tried so far in a run, by what they are called.
const tried_before = new WeakMap<World, Map<string, number>>()

export async function conventions_check(world: World, prng: Prng, page: Page): Promise<void> {
  if (page.program.gone) return
  said_check(world, page)
  await empty_check(world, page)
  await parts_check(world, page, false)
  if (page.program.gone) return
  const hand = new Hand(world, page)
  const all = hand.pressables().filter((one) => state_of(one) !== null && !one.matches(does_more) &&
    one.closest('.tl-canvas') === null)
  if (all.length === 0) return
  const counts = tried_before.get(world) ?? new Map<string, number>()
  tried_before.set(world, counts)
  const at = pick_weighted(prng, all.map((one, which) =>
    [which, 1 / (1 + 4 * (counts.get(unmarked(one)) ?? 0))] as const))
  const one = all[at]!
  counts.set(unmarked(one), (counts.get(unmarked(one)) ?? 0) + 1)
  // Few people have a keyboard at their phone.
  const keys = page.device.browser.kind !== 'phone' && prng.chance(0.25)
  await control_try(world, prng, page, one, keys ? 'key' : 'press')
}
