// Somebody does something that asks the computer, and does something else before the answer is
// there: presses the same again, goes back, closes, leaves, opens another, throws away, types on,
// records, looks away, turns the device, or another device changes the same thing. Then the answers
// come, in whatever order, or are refused or lost. After that the page shows what one opened anew
// shows, what was chosen last is chosen, what was written is there, and nothing goes on for ever.

import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { broken_check, microphone_check } from './checks'
import { unmarked } from './conventions'
import { does_something, unlike } from './failing'
import { place_of, still } from './fresh'
import { rows_of } from './gone'
import { HeldBack, type Outcome } from './held_back'
import { label_of } from './hands'
import { thing_changes, things_end, things_make, type Made } from './named'
import { file_given } from './picked'
import { page_calm, path_some, until } from './pages'
import { shown_read } from './shown'
import { name_of, opened_of, stays_open, unlike_in_peace, type Trail } from './in_peace'
import { asks_beside } from './quiet'
import { left_quiet } from './speech'

const some_of_each = ['to-do', 'to-do', 'project', 'board', 'workflow']
const tries_max = 8
const presses_max = 18
// After so many the page is laid beside another.
const looks_every = 4
// So many presses that ask nothing, and another place is opened.
const silent_max = 4
const here_ms_max = 12_000
const busy_ms_max = 20_000
const asks_ms_max = 1200
const after_ms = 600
// Longer than this, a trail is not walked again.
const trail_max = 12

// A thing somebody does, by its kind, and what of it can be seen afterwards.
type Deed = {
  readonly kind: string
  readonly words: string
  readonly act: () => Promise<unknown>
  // Whether it stands: null when it chooses nothing, or is no more there to be looked at.
  readonly chosen: () => boolean | null
  // Does the same on another page. False when that cannot be done there.
  readonly again: (there: Meanwhile) => Promise<boolean>
}
// Words somebody wrote, before what sends them is pressed or while an answer is awaited.
type Words = { readonly text: string; readonly field: string }
type Way = readonly [Deed, number]

// The pairs of kinds this run has tried.
const tried_by = new WeakMap<World, Set<string>>()
const tried = (world: World): Set<string> => set_of(tried_by, world)
// The kinds of links that led where they say in this run.
const leading_by = new WeakMap<World, Set<string>>()
const leading = (world: World): Set<string> => set_of(leading_by, world)

// What a control of a kind asked for when it was pressed, and how often each was asked for in this
// step's way: what is sent decides whose turn it is.
type Sent = { readonly by: Map<string, readonly string[]>; readonly turns: Map<string, number> }
const sent_by = new WeakMap<World, Sent>()
function sent(world: World): Sent {
  const all = sent_by.get(world) ?? { by: new Map(), turns: new Map() }
  sent_by.set(world, all)
  return all
}
const hears = 'asks for the microphone'

const set_of = (by: WeakMap<World, Set<string>>, world: World): Set<string> => {
  const all = by.get(world) ?? new Set<string>()
  by.set(world, all)
  return all
}

const kind_of = (one: Element): string => {
  const [first = ''] = (one.getAttribute('class') ?? '').split(' ').filter((name) =>
    name !== 'button' && name !== '')
  const words = unmarked(one).replace(/^.*?“/, '').split(/[\s”,:]+/).slice(0, 2).join(' ')
  return `${one.tagName.toLowerCase()}.${first} ${words.replace(/[\d…]+/g, '')}`
}

const discards = /\b(discard|delete|remove|throw|clear|forget|skip)\b/i
const closes = /^(close|cancel|done|not now|dismiss|hide|back|keep)\b/i
const talks = /\b(record|recording|talk|talking|voice)\b/i
const leaves = 'a[href],[role="tab"],.rail-toggle,.rail__place,.chat__agent,.chat-toggle__button'

const chooses_nothing = ['looks away', 'turns the device']
const long_fields = 'textarea,[contenteditable]'

class Meanwhile {
  hand: Hand
  words: Words[] = []
  // The kinds pressed since anything was asked for.
  private readonly silent: string[] = []
  // What the last thing done opened.
  opened: { readonly one: Element; readonly name: string }[] = []
  // What was done since the page was opened. Null once something was changed by it.
  trail: Trail<Meanwhile> | null = null
  readonly log: string[] = []

  constructor(
    readonly world: World, readonly prng: Prng, public page: Page, readonly made: Made[],
  ) {
    this.hand = new Hand(world, page)
  }

  get gone(): boolean {
    return this.page.program.gone || this.page.closed
  }

  // A link may have led to another page, or somebody loaded it again.
  async follow(): Promise<boolean> {
    const tab = this.page.device.shown
    await until(this.world, () => tab?.loading !== true, here_ms_max)
    const page = tab?.page ?? null
    if (page === null || page.program.gone) return false
    if (page !== this.page) {
      this.page = page
      this.hand = new Hand(this.world, page)
      this.trail = { place: place_of(page), done: [] }
      await until(this.world, () => this.gone || page.connected().size > 0, here_ms_max)
    }
    return !this.gone
  }

  get pressables(): Element[] {
    return this.hand.pressables().filter((one) => one.closest('.tl-canvas') === null)
  }

  // What is chosen by a press, and how it is seen that it is.
  private chosen(one: Element): Deed['chosen'] {
    // A press beside an open menu only closes that.
    if (this.hand.document.querySelector('[role="menu"],[role="listbox"]') !== null) {
      return () => null
    }
    const role = one.getAttribute('role')
    if (role === 'tab') return this.stays(one, 'aria-selected', 'true')
    if (role === 'radio') return this.stays(one, 'aria-checked', 'true')
    const says = ['aria-checked', 'aria-pressed'].find((name) => one.hasAttribute(name))
    if (says !== undefined) return this.stays(one, says, null)
    const href = one.getAttribute('href')
    return href?.startsWith('/') ? this.leads(kind_of(one), href) : () => null
  }

  // A control says what it is. What it says soon after the press is what it goes on saying.
  private stays(one: Element, says: string, value: string | null): Deed['chosen'] {
    const { hand } = this
    const [label, role] = [label_of(one), one.getAttribute('role')]
    let right = value
    return () => {
      const now = one.isConnected ? one : hand.pressables().find((each) =>
        each.getAttribute('role') === role && label_of(each) === label)
      if (now === undefined || this.gone) return null
      right ??= now.getAttribute(says)
      return now.getAttribute(says) === right
    }
  }

  // A link leads where it says, unless links of its kind do something else on this page.
  private leads(kind: string, href: string): Deed['chosen'] {
    const { page, world } = this
    const { pathname, search } = new URL(href, page.entry.url)
    let was_there = false
    return () => {
      if (this.gone) return null
      const at = new URL(page.entry.url)
      const there = at.pathname === pathname && at.search === search
      was_there ||= there
      if (there) leading(world).add(kind)
      return there ? true : was_there || leading(world).has(kind) ? false : null
    }
  }

  press(one: Element): Deed {
    const [kind, words] = [kind_of(one), unmarked(one)]
    return {
      kind, words, chosen: this.chosen(one), act: () => this.touches(one),
      again: async (there) => {
        const same = there.pressables.filter((each) => kind_of(each) === kind &&
          unmarked(each) === words)
        if (same.length !== 1) return false
        await there.touches(same[0]!)
        return true
      },
    }
  }

  private async touches(one: Element): Promise<void> {
    const { hand, page, prng, world } = this
    await hand.press(one, page.device.touch ? 'touch' : 'mouse')
    // The system may show the person their files now.
    const file = this.gone ? null : await file_given(prng, page, hand)
    if (file !== null) world.note(`meanwhile chooses ${file}`)
  }

  // One that sends what had the fewest turns in this run. What was never pressed is taken for one
  // that had a turn, and what sent nothing is left alone.
  first(): Element | null {
    const { by, turns } = sent(this.world)
    const least = new Map<string, number>()
    for (const kind of new Set(this.pressables.map(kind_of))) {
      const asks = by.get(kind)
      if (asks?.length === 0) continue
      least.set(kind, asks === undefined ? 1
        : Math.min(...asks.map((each) => (turns.get(each) ?? 0) + (each === hears ? 0 : 1))))
    }
    if (least.size === 0) return null
    const lowest = Math.min(...least.values())
    const kind = pick(this.prng, [...least].filter(([, count]) => count === lowest)
      .map(([name]) => name))
    // Of many alike, as the boards of a list, one is as good as the other.
    return pick(this.prng, this.pressables.filter((one) => kind_of(one) === kind))
  }

  // What came of a first press.
  asked(kind: string, asks: readonly string[]): void {
    const { by, turns } = sent(this.world)
    by.set(kind, asks)
    // What asks for nothing itself may open the way to what does.
    if (asks.length === 0) this.silent.push(kind)
    else {
      for (const before of this.silent.splice(0)) {
        if (by.get(before)?.length === 0) by.set(before, asks)
      }
    }
    for (const one of asks) turns.set(one, (turns.get(one) ?? 0) + 1)
  }

  // All that can be done now, after a first thing.
  private ways(first: Element, kind: string, listens: boolean): Way[] {
    const { prng, hand, page, made } = this
    const all = this.pressables
    const tab = page.device.shown!
    const some = (weight: number, which: (one: Element) => boolean): Way[] => {
      const found = all.filter((one) => one !== first && which(one))
      return found.length === 0 ? [] : [[this.press(pick(prng, found)), weight]]
    }
    const plain = (words: string, act: Deed['act'], again?: Deed['again']): Deed =>
      ({ kind: words, words, act, chosen: () => null, again: again ?? (async () => true) })
    const { device } = page
    const mark = rows_of(hand).find(({ box }) => box.contains(first))?.mark
    const its = made.find((one) => one.mark === mark) ?? made[0]
    const field = hand.writables()[0]
    // Going back within a page leaves a part of it, and otherwise all of it at once.
    const stays = tab.entries[tab.at - 1]?.page === page.entry.page
    return [
      ...(all.includes(first) ? [[this.press(first), 4] as const] : []),
      ...(tab.at === 0 ? []
        : [[plain('goes back', async () => tab.move(-1), goes_back), stays ? 6 : 1] as const]),
      [plain('Escape', () => new Keys(hand).key('Escape'), async (there) => {
        await new Keys(there.hand).key('Escape')
        return true
      }), 2],
      ...some(5, (one) => closes.test(label_of(one))),
      ...some(3, (one) => discards.test(label_of(one))),
      ...some(listens ? 24 : 8, (one) => one.matches(leaves)),
      ...some(8, (one) => kind_of(one) === kind),
      ...some(4, (one) => first.parentElement?.contains(one) === true),
      ...some(3, (one) => talks.test(label_of(one))),
      ...some(4, () => true),
      ...(field === undefined ? [] : [[this.types(field), 3] as const]),
      [plain('looks away', async () => {
        device.awake_set(false)
        await settled(this.world, pick(prng, [200, 1500, 8000]))
        device.awake_set(true)
      }), 2],
      [plain('turns the device', async () => {
        const { width, height } = device.size
        device.size_set({ width: height, height: width })
        // Another page would be opened at the size this one came to later.
      }, async () => false), 1],
      ...(its === undefined ? [] : [[plain('another device changes it', async () => {
        made.splice(made.indexOf(its), 1)
        await thing_changes(this.world, prng, its)
      }), 3] as const]),
    ]
  }

  second(first: Element, kind: string, listens: boolean): Deed {
    const all = this.ways(first, kind, listens)
    const fresh = all.filter(([{ kind: one }]) => !tried(this.world).has(`${kind} + ${one}`))
    return pick_weighted(this.prng, fresh.length > 0 ? fresh : all)
  }

  // Writes where there is a place for it, and gives what can be pressed only since: what sends it.
  async writes(): Promise<Element | null> {
    const { hand, prng } = this
    const fields = hand.writables().filter((one) => one.matches(long_fields))
    if (fields.length === 0) return null
    const before = new Set(this.pressables)
    await this.types(pick(prng, fields)).act()
    await settled(this.world, 300)
    const since = this.gone ? [] : this.pressables.filter((one) => !before.has(one) &&
      !closes.test(label_of(one)) && !discards.test(label_of(one)))
    return since.length === 0 ? null : pick(prng, since)
  }

  // Something is written on. It stands in its field, or is kept for it, whatever comes.
  private types(field: Element): Deed {
    const { hand, page, prng } = this
    const words = `mw${prng.below(1e6).toString(36)}`
    return {
      kind: `types in ${field.tagName.toLowerCase()} ${kind_of(field)}`,
      words: `types ${words} in ${unmarked(field)}`,
      act: async () => {
        await hand.press(field, page.device.touch ? 'touch' : 'mouse')
        if (hand.document.activeElement !== field) return
        await new Keys(hand).write(words, 'keys', 5)
        // A search is over with what it searched.
        if (stands(hand, words) && field.matches(long_fields)) {
          this.words.push({ text: words, field: unmarked(field) })
        }
      },
      chosen: () => null,
      again: async () => false,
    }
  }

  find(rule: string, words: string, detail: string): void {
    const { page } = this
    this.world.finding('a page does what it says', rule, words, `${detail}\n${
      this.log.slice(-4).join('\n')}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
  }
}

async function goes_back({ page: { device } }: Meanwhile): Promise<boolean> {
  if (device.shown === null || device.shown.at === 0) return false
  device.shown.move(-1)
  return true
}

const stands = (hand: Hand, words: string): boolean =>
  (hand.document.body.textContent ?? '').includes(words) ||
  [...hand.document.querySelectorAll('input,textarea')].some((one) =>
    (one as HTMLInputElement).value.includes(words))

// What somebody chose or wrote last stands, once all answers are there.
async function last_judged(it: Meanwhile, last: Deed, held: HeldBack): Promise<boolean> {
  const { world } = it
  const refused = held.all.some(({ outcome }) => outcome !== 'as it was')
  const right = () => it.gone || last.chosen() !== false
  if (refused) return true
  // What was opened last is not put away by an answer to what was done before.
  const shut = () => it.gone ? undefined
    : it.opened.find(({ one, name }) => !stays_open(it.page, one, name))
  if (shut() !== undefined) {
    it.find(`does not stay open: ${last.kind}`, 'Somebody opened something while a page waited ' +
      'for an answer to something else. Once the answer is there, it is gone.', shut()!.name)
    return false
  }
  if (await until(world, right, here_ms_max)) return true
  it.find(`not what was chosen last: ${last.kind}`, 'While a page waited for an answer somebody ' +
    'chose or wrote something else. Once the answer is there, that does not stand.', last.words)
  return false
}

// What was written is shown, kept in the browser, or taken by the computer.
async function words_judged(it: Meanwhile, held: HeldBack): Promise<boolean> {
  const { world, hand, page } = it
  const { words } = it
  it.words = []
  const lost = () => words.find(({ text }) => !it.gone && !stands(hand, text) &&
    !held.taken.includes(text) &&
    ![...page.device.browser.storage].some(([, kept]) => kept.includes(text)))
  if (await until(world, () => lost() === undefined, here_ms_max)) return true
  it.find(`words are gone: ${lost()!.field}`, 'Somebody wrote something, and did something else ' +
    'while an answer was awaited. The words are not shown, not kept in the browser, and the ' +
    'computer did not take them.', lost()!.text)
  return false
}

// `beside` lays it beside another page too, which costs more.
async function judged(
  it: Meanwhile, beside: { deeds: readonly Deed[]; held: HeldBack } | null,
): Promise<boolean> {
  const { world, page } = it
  if (beside === null) await settled(world, after_ms)
  else await still(world, page)
  const busy = () => [...page.window.document.querySelectorAll('[aria-busy="true"]')].length > 0
  await until(world, () => it.gone || !busy(), busy_ms_max)
  if (it.gone || broken_check(world, page)) return false
  await left_quiet_by_hand(it)
  if (it.gone) return false
  await microphone_check(world, page)
  if (it.gone) return false
  if (beside === null) return true
  const in_peace = await peace_judged(it, beside.deeds, beside.held)
  if (in_peace !== null) return in_peace
  const [apart] = await unlike({ world, page, gone: it.gone })
  if (apart === undefined || it.gone) return !it.gone
  it.find(`not the same: ${apart.split('\n')[0]}`, 'Somebody did something else while a ' +
    'page waited for an answer. It goes on showing what a page opened now does not show.', apart)
  return false
}

// A recording that goes on and is shown is ended, as the person would.
async function left_quiet_by_hand({ page }: Meanwhile): Promise<void> {
  const { device } = page
  device.hand = false
  await left_quiet(device)
  device.hand = true
}

// Of each thing done: all the same mostly, or some go wrong and others not.
function outcomes_some(prng: Prng): Outcome[] {
  const some = () =>
    pick_weighted<Outcome>(prng, [['as it was', 7], ['refused', 1.5], ['lost', 1.5]])
  const all = some()
  return prng.chance(0.6) ? [all, all, all] : [some(), some(), some()]
}

// One thing, another before the first is answered, often a third, and then the answers. False when
// the page is no more what it should be.
async function pair_tried(
  it: Meanwhile, one: Element, held: HeldBack, looks: boolean,
): Promise<boolean> {
  const { world, prng, page } = it
  const first = it.press(one)
  const deeds = [first]
  let wrote = it.words.length > 0
  held.holds = true
  try {
    await first.act()
    await until(world, () => it.gone || held.waited(0).length > 0, asks_ms_max)
    it.asked(first.kind, held.waited(0).map(({ method, path }) => `${method} ${path}`))
    if (held.waited(0).length === 0 || it.gone) return !it.gone
    const listens = held.waited(0).some(({ method }) => method === 'asks for')
    await settled(world, pick(prng, [0, 30, 300]))
    for (const more of prng.chance(0.5) ? [1, 2] : [1]) {
      const next = it.second(one, first.kind, listens)
      held.doing = more
      const open = new Set(opened_of(page))
      await next.act()
      deeds.push(next)
      await settled(world, pick(prng, [0, 30, 300]))
      it.opened = opened_of(page).filter((each) => !open.has(each))
        .map((each) => ({ one: each, name: name_of(each) }))
      next.chosen()
      if (it.gone) break
    }
    for (const { kind } of deeds.slice(1)) tried(world).add(`${first.kind} + ${kind}`)
    const order = deeds.map((_, at) => at)
    if (prng.chance(0.4)) order.reverse()
    const asked = held.waited(0).map(({ method, path }) => `${method} ${path}`).join(', ')
    const did = deeds.map(({ words }) => words).join(', then ')
    const how = `${held.outcomes.slice(0, deeds.length).join(', ')}${
      order[0] === 0 ? '' : ', the last one first'}`
    it.log.push(`${page.device.name}, page ${page.number}: ${did}; ${asked}: ${how}`)
    world.note(`meanwhile: ${it.log.at(-1)}`)
    await held.let_go(order, pick(prng, [0, 50, 400]), () => last_of(deeds).chosen())
    if (page.device.shown?.page !== page) return await it.follow()
    wrote ||= it.words.length > 0
    const throws_away = deeds.some(({ kind, words }) => kind === 'Escape' ||
      closes.test(label_in(words)) || discards.test(label_in(words)))
    if (throws_away) it.words = []
    if (!(await words_judged(it, held)) || !(await last_judged(it, last_of(deeds), held))) {
      return false
    }
    const right = await judged(it, looks ? { deeds, held } : null)
    return right && (prng.chance(0.8) || await still_works(it, one))
  } finally {
    held.end()
    // Words once written are not written again elsewhere. Another page begins anew.
    if (it.page === page) {
      if (held.changes || !held.made_good || wrote) it.trail = null
      it.trail?.done.push(...deeds.map(({ again }) => again))
    }
  }
}

// The same done in peace, on a page opened where this one was, shows the same. Null when it
// cannot be done there.
async function peace_judged(
  it: Meanwhile, deeds: readonly Deed[], held: HeldBack,
): Promise<boolean | null> {
  const { world, trail } = it
  if (trail === null || held.changes || !held.made_good) return null
  if (trail.done.length > trail_max) return null
  const done = [...trail.done, ...deeds.map(({ again }) => again)]
  const found = await unlike_in_peace(world, it, { ...trail, done },
    (page) => new Meanwhile(world, it.prng, page, []))
  if (found === undefined) return null
  if (found === null || it.gone) return !it.gone
  const about = `${found.split('\n')[0]}, last ${deeds.at(-1)!.kind}`
  it.find(`something else than in peace: ${about}`, 'Somebody did something else while a page ' +
    'waited for an answer. It goes on showing something else than a page on which the same is ' +
    'done with the answers in between.', found)
  return false
}

const label_in = (words: string): string => /“(.*)”/.exec(words)?.[1] ?? words

// To look away or to turn the device chooses nothing.
const last_of = (deeds: readonly Deed[]): Deed =>
  [...deeds].reverse().find(({ kind }) => !chooses_nothing.includes(kind))!

// What was pressed first can be pressed again, and something comes of it.
async function still_works(it: Meanwhile, one: Element): Promise<boolean> {
  const { world, page, hand } = it
  const open = hand.document.querySelector('[role="menu"],[role="listbox"]') !== null
  if (open || !hand.pressables().includes(one)) return true
  const { words, act } = it.press(one)
  // A place one is at already, and what is chosen already, are left as they are.
  if (one.matches('a,[role="radio"],[role="tab"],[aria-current]')) return true
  if (await does_something({ world, page, hand }, one, act)) return true
  it.find(`does nothing any more: ${words}`, 'It asked the computer when it was pressed, and ' +
    'somebody did something else before the answer came. Now nothing happens when it is pressed.',
    shown_read(page).text.slice(0, 800))
  return false
}

async function pairs_tried(it: Meanwhile): Promise<number> {
  const { world, prng } = it
  let [count, silent] = [0, 0]
  for (let press = 0; press < presses_max && count < tries_max; press += 1) {
    if (silent >= silent_max) {
      it.page.device.shown?.open(await path_some(world, prng))
      silent = 0
    }
    if (!(await it.follow())) return count
    await settled(world, after_ms)
    it.words = []
    const held = new HeldBack(world, it.page, outcomes_some(prng))
    const one = (prng.chance(0.2) ? await it.writes() : null) ?? it.first()
    if (one === null) {
      held.end()
      await new Keys(it.hand).key('Escape')
      silent += 1
      continue
    }
    const before = it.log.length
    const goes_on = await pair_tried(it, one, held, count % looks_every === looks_every - 1)
    if (it.log.length > before) count += 1
    silent = it.log.length > before ? 0 : silent + 1
    if (!goes_on) {
      world.note(`no more is done on this page after ${unmarked(one)}`)
      break
    }
  }
  return count
}

// At the end nobody does anything, and nothing goes on for what is left.
async function quiet_judged(it: Meanwhile): Promise<void> {
  if (!(await it.follow())) return
  const { world, page } = it
  for (let more = 0; more < 3 && opened_of(page).length > 0 && !it.gone; more += 1) {
    await new Keys(it.hand).key('Escape')
    await settled(world, after_ms)
  }
  if (it.gone) return
  await left_quiet_by_hand(it)
  await still(world, page)
  if (it.gone) return
  await microphone_check(world, page)
  // One who goes on recording, and sees it, is not done.
  if (it.gone || page.sounding.recorders > 0) return
  const asks = await asks_beside(world, page)
  if (asks === null) return world.note('a quiet minute is not laid beside another')
  world.note(`a quiet minute beside another page: ${asks.length} asked for more`)
  const [first] = asks
  if (first === undefined) return
  it.find(`goes on asking: ${first.replace(/[?,].*/, '')}`, 'What was shown is closed or left, ' +
    'and the page asks for it on and on. A page opened now at the same place does not.',
    asks.join('\n'))
}

const meanwhile: Step = {
  name: 'something else is done while an answer is awaited', weight: 2, calm: 3,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, ({ has_road }) => !has_road,
      () => path_some(world, prng))
    if (page === null) return
    const { device } = page
    const { size } = device
    device.hand = true
    const made = await things_make(world, some_of_each)
    const it = new Meanwhile(world, prng, page, [...made])
    try {
      // What is wrong already is told elsewhere.
      const [apart] = await unlike({ world, page, gone: it.gone })
      if (apart !== undefined) return world.note(`it is not as one opened anew: ${apart}`)
      it.trail = { place: place_of(page), done: [] }
      const count = await pairs_tried(it)
      await quiet_judged(it)
      world.note(`${count} things done while an answer was awaited`)
    } finally {
      it.page.failing = null
      device.awake_set(true)
      device.size_set(size)
      device.hand = false
      await things_end(world, made)
      await left_quiet(device)
    }
  },
}

export const meanwhile_steps: readonly Step[] = [meanwhile]
