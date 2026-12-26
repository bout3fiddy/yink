// A person talks to a page, and what can happen to the microphone meanwhile.

import { pick, pick_weighted } from '../../outside/chance'
import type { Device } from '../../screen/device'
import { Hand, type Pointer } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Way } from '../../screen/microphone'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import type { Mark } from '../../world/marks'
import { anywhere } from '../../world/person'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { at_page, label_of, line_some, pointer_some, press_some } from './hands'
import { devices, until } from './pages'
import {
  measures, measures_changed, part_begun, part_ended, sounding_check, talk_begun, talk_over,
  type Talk,
} from './said'
import { shown_read } from './shown'

// What a person who wants to talk, or is done talking, looks for on the screen.
export const begins = /^(record|start talking|talk|speak|dictate)\b|\bhold to talk\b/i
export const opens = /^(chat|message)\b/i
export const sends = /\bsend\b/i
const stops = /\b(stop|done|finish)\b/i
export const throws_away = /\bdiscard\b/i
const pauses = /\bpause\b/i
const goes_on = /^(continue|carry on|resume)\b/i
// What a page calls a recording that goes on, and one that rests.
const rests = /\bpaused$/i

// Where somebody talks: in the chat, or to what they draw. A page may record in both at once, and
// each has a name and buttons of its own.
export type Into = 'the chat' | 'the drawing'
const records: Record<Into, RegExp> = { 'the chat': /^recording$/i, 'the drawing': /^talking$/i }
export const records_any = /^(recording|talking)$/i
const not_its: Record<Into, RegExp> = {
  'the chat': /\b(take|talking)\b/i, 'the drawing': /\brecording\b/i,
}

// How long a microphone may take, with the person's answer to the question about it.
const begins_ms_max = 14_000
const felt_ms_max = 3000
// How often whoever talks looks at their page: what it tells may stand there for four seconds.
const looks_ms = 2000
// Whoever talks to a page that hears nothing is told so before they said it all.
const told_ms = 12_000
// So long may what a page told of the recording before still stand there.
const stands_ms = 6000

export const said_of = (one: Element) => ['aria-label', 'title', 'aria-description']
  .flatMap((name) => one.getAttribute(name) ?? []).concat(one.textContent ?? '')

export const named = (hand: Hand, words: RegExp) =>
  hand.pressables().filter((one) => said_of(one).some((said) => words.test(said)))

const to_drawing = (one: Element) => said_of(one).some((said) => /\bhold to talk\b/i.test(said))
export const into_of = (button: Element): Into => to_drawing(button) ? 'the drawing' : 'the chat'

const no_sound = /\b(no sound|silent|hears? nothing|nothing is heard)\b/i
const tells = '[role="status"],[role="alert"],[aria-live]'

export const shows = (page: Page, words: RegExp) => !page.program.gone &&
  [...page.window.document.querySelectorAll('[aria-label]')]
    .some((one) => words.test(one.getAttribute('aria-label')!))

// One person at one page, from the press that begins a recording to what they do with it.
export class Speaker {
  private readonly hand: Hand
  private readonly mark: Mark
  private readonly words: string
  private readonly talk: Talk
  private readonly pressed_ms: number
  // When the page last told that it hears nothing, and when it was last seen to record.
  private told_at_ms = -Infinity
  private seen_ms = 0

  constructor(
    private readonly world: World, private readonly prng: Prng, private readonly page: Page,
    private readonly kind: Pointer, private readonly into: Into,
  ) {
    const { device } = page
    this.hand = new Hand(world, page)
    this.mark = world.mark('spoken', device.browser.person, anywhere)
    this.words = device.microphone.words = world.words(prng, this.mark, 60, 0)
    device.microphone.talking = true
    this.talk = talk_begun(world, page, this.mark)
    this.pressed_ms = world.clock.elapsed_ms()
  }

  private get there(): boolean {
    return !this.page.program.gone && this.page.device.shown?.page === this.page
  }

  private readonly records = (): boolean => {
    const seen = shows(this.page, records[this.into])
    if (seen) this.seen_ms = this.world.clock.elapsed_ms()
    return seen
  }

  // They go on no longer, or see that the page does not: it may have ended while it was away.
  private readonly part_over = (): boolean => {
    this.records()
    return part_ended(this.talk, this.seen_ms)
  }

  private async press(words: RegExp, last = false): Promise<boolean> {
    const all = (this.there ? named(this.hand, words) : [])
      .filter((one) => !said_of(one).some((said) => not_its[this.into].test(said)))
    if (all.length === 0) return false
    const button = last ? all.at(-1)! : pick(this.prng, all)
    this.world.note(`${this.page.device.name}, page ${this.page.number}: goes on with ${
      label_of(button)}`)
    return this.hand.press(button, this.kind)
  }

  // Presses what begins a recording, or holds it, and sees whether the page records.
  async begins(button: Element, hold_ms: number): Promise<void> {
    const pressed = this.hand.press(button, this.kind, hold_ms)
    await this.sees_it()
    await pressed
    if (!this.records()) this.part_over()
  }

  private async sees_it(): Promise<void> {
    const seen = await until(this.world, this.records, begins_ms_max)
    if (seen) part_begun(this.world, this.talk)
  }

  // Holds the recording, says something to somebody else, and goes on with it, or does not.
  async rests(): Promise<void> {
    const { world, prng, page: { device: { microphone, browser } } } = this
    const went_on = this.part_over()
    if (!(await this.press(pauses))) return void (went_on && part_begun(world, this.talk))
    const held = await until(world, () => shows(this.page, rests) && !this.records(), felt_ms_max)
    // Another recording may go on beside this one.
    if (held && this.page.hearing.size === 0) {
      const aside = world.mark('said aside', browser.person, anywhere)
      aside.nowhere = 'while a recording was paused'
      microphone.words = world.words(prng, aside, 60, 0)
    }
    await settled(world, prng.between(100, pick(prng, [2000, 10_000, 60_000])))
    microphone.words = this.words
    await settled(world, 100)
    if (prng.chance(0.75) && await this.press(goes_on)) await this.sees_it()
  }

  // What the page tells while they talk.
  readonly looks = (): void => {
    if (this.page.program.gone) return
    if (!this.records()) this.part_over()
    const told = [...this.page.window.document.querySelectorAll(tells)]
    if (told.some((one) => no_sound.test(one.textContent ?? ''))) {
      this.told_at_ms = this.world.clock.elapsed_ms()
    }
  }

  // Whoever talks for long to a microphone that gives nothing is told, and nobody else.
  async told(): Promise<void> {
    const { world, page } = this
    const { microphone } = page.device
    const { at_ms, words } = microphone.speaking.now
    const since_ms = Math.max(at_ms, this.pressed_ms)
    if (!this.there || !page.device.shows(page) || page.device.asleep ||
      world.clock.elapsed_ms() - since_ms < told_ms) return
    const says = () => this.told_at_ms >= since_ms || no_sound.test(shown_read(page).text)
    const live = () => microphone.open_on(page) > 0 || this.records()
    if (words === null && this.talk.parts.length > 0 && live() &&
      !(await until(world, () => !this.there || says(), felt_ms_max))) {
      world.finding('whoever waits is told', 'a microphone gives nothing',
        'A page records a microphone that gives no sound at all, and does not say so.',
        `for ${world.clock.elapsed_ms() - since_ms} ms\n${shown_read(page).text.slice(0, 800)}`)
    }
    if (microphone.holds !== 'voice' || microphone.changes !== this.talk.changes ||
      !this.talk.measured || !measures(page) || this.told_at_ms < since_ms + stands_ms) return
    world.finding('a page does what it says', 'a microphone is said to be silent',
      'A page says that its microphone gives no sound, and somebody talks all the time.',
      shown_read(page).text.slice(0, 800))
  }

  async ends(chosen: 'send' | 'throw away' | null = null): Promise<void> {
    const { world, prng, talk } = this
    const way = chosen ?? pick_weighted(prng, [['send', 6], ['stop', 3], ['throw away', 2]])
    this.part_over()
    // What is said to a drawing ends first: until then only an earlier take can be thrown away.
    if (way === 'throw away' && this.into === 'the drawing' && await this.press(stops)) {
      await settled(world, prng.between(300, 3000))
    }
    if (way === 'throw away' && await this.press(throws_away, true)) {
      return talk_over(world, talk, 'gone')
    }
    if (way !== 'send' || !(await this.press(sends))) {
      if (!(await this.press(stops)) || !prng.chance(0.7)) return
      await settled(world, prng.between(300, 3000))
      if (!(await this.press(sends))) return
    }
    talk_over(world, talk, 'sent')
  }
}

// What begins a recording there. Where one can talk is often behind something else, as it is
// where others are talked to.
async function ways_in(
  world: World, prng: Prng, page: Page, into: Into | null,
): Promise<Element[]> {
  const hand = new Hand(world, page)
  const all = () => named(hand, begins).filter((one) =>
    into === null || to_drawing(one) === (into === 'the drawing'))
  const written = hand.document.querySelector('.chat__voice') !== null
  const there = all().length > 0 && (into !== null || written || prng.chance(0.5))
  const [way] = there ? [] : named(hand, opens)
  if (way !== undefined && await hand.press(way, pointer_some(page, prng))) {
    await settled(world, 800)
  }
  return all()
}

// Somebody says one thing to a page, from the press that begins it to what they do with it.
// Whether they found where to.
export async function talked(
  world: World, prng: Prng, page: Page, into: Into | null = null,
): Promise<boolean> {
  const all = await ways_in(world, prng, page, into)
  if (all.length === 0) return false
  const button = pick(prng, all)
  const ms = prng.between(50, pick(prng, [1500, 8000, 40_000]))
  const held = said_of(button).some((said) => /\bhold to\b/i.test(said))
  const holds = held || !world.calm && prng.chance(0.25)
  // Whoever has to hold it lets go once it has begun, or holds it all the time they talk.
  const hold_ms = !holds ? 60 : held && prng.chance(0.7) ? prng.between(500, 1500) : ms
  world.note(`${page.device.name}, page ${page.number}: ${holds ? 'holds' : 'presses'} ` +
    `${label_of(button)} and talks for ${ms} ms`)
  const speaker = new Speaker(world, prng, page, pointer_some(page, prng), into_of(button))
  await speaker.begins(button, hold_ms)
  await talks_on(world, prng, page, ms - hold_ms, speaker.looks)
  await speaker.told()
  if (!page.program.gone) sounding_check(world, page, true)
  // Some say all they want to say, and rest a while before they do anything else.
  if (prng.chance(0.4)) await silence(world, prng, page)
  for (let count = 0; count < 3 && prng.chance(0.35); count += 1) {
    await speaker.rests()
    await talks_on(world, prng, page, prng.between(200, 6000), speaker.looks)
  }
  // Some do something else meanwhile, and end it later.
  if (!world.calm && prng.chance(0.2)) {
    world.clock.after(prng.between(1000, 90_000), page.program, () => void speaker.ends())
    return true
  }
  await speaker.ends()
  await settled(world, world.calm ? 2000 : prng.between(0, 500))
  return true
}

const talk: Step = {
  name: 'somebody talks to a page', weight: 2, calm: true,
  run: at_page(async (world, prng, page) => {
    if (!(await talked(world, prng, page))) await press_some(world, prng, page)
  }),
}

// They talk, and may draw what they talk of.
async function talks_on(
  world: World, prng: Prng, page: Page, ms: number, looks: () => void,
): Promise<void> {
  const until_ms = world.clock.elapsed_ms() + ms
  const draws = prng.chance(0.5)
  while (world.clock.elapsed_ms() < until_ms && !page.program.gone) {
    const hand = new Hand(world, page)
    const canvas = draws ? hand.canvas() : null
    if (canvas !== null) {
      const { width, height } = page.device.size
      const from = { x: prng.between(20, width - 20), y: prng.between(60, height - 60) }
      const line = line_some(prng, from, prng.between(20, 300))
      for (const one of await hand.draw(pointer_some(page, prng), canvas, [line], 16) ?? []) {
        await one.up()
      }
    }
    const left_ms = until_ms - world.clock.elapsed_ms()
    await settled(world, Math.max(1, Math.min(left_ms, looks_ms)))
    looks()
  }
}

async function silence(world: World, prng: Prng, { device }: Page): Promise<void> {
  device.microphone.talking = false
  await settled(world, prng.between(500, 20_000))
  device.microphone.talking = true
}

// Nobody goes away and lets their device listen, or holds a take on for hours. What lies over the
// page is closed first, as they would.
const closes_max = 3
export async function left_quiet(device: Device, own_hand = false): Promise<void> {
  for (let count = 0; count < closes_max; count += 1) {
    const page = device.shown?.page ?? null
    if (page === null || page.program.gone || (device.hand && !own_hand)) return
    if (device.microphone.open_on(page) === 0) return
    const hand = new Hand(device.world, page)
    const stop = hand.pressables().find((one) => one.getAttribute('data-listening') === 'true' ||
      said_of(one).some((said) => /^(stop talking|stop recording|discard recording)\b/i.test(said)))
    if (stop !== undefined) await hand.press(stop, device.touch ? 'touch' : 'mouse')
    else await new Keys(hand).key('Escape')
    await settled(device.world, 1000)
  }
}

const change: Step = {
  name: 'a microphone changes', weight: 0.8,
  run: (world, prng) => {
    const all = devices(world).filter(({ secure }) => secure)
    if (all.length === 0) return
    const device = pick(prng, all)
    const { microphone } = device
    const what = pick_weighted(prng, [
      ['taken', 3], ['lost', 1], ['hearing', 4], ['allowed', 2], ['deaf', 3], ['ways', 2],
    ])
    world.note(`the microphone of ${device.name} changes: ${what}`)
    if (what === 'taken') {
      microphone.taken(false)
      world.clock.after(prng.between(10, 20_000), null, () => microphone.given_back())
    } else if (what === 'lost') microphone.taken(true)
    else if (what === 'deaf') pages_deaf(world, prng, device)
    else if (what === 'ways') {
      microphone.reads = pick_weighted(prng, sound_ways)
      microphone.calls = pick_weighted(prng, sound_ways)
      measures_changed(world)
    }
    else if (what === 'hearing') hearing_change(world, prng, device)
    else {
      device.microphone_allowed = pick(prng, ['granted', 'denied', 'prompt'])
      if (device.microphone_allowed === 'denied') microphone.taken(true)
      device.agrees = prng.chance(0.7)
    }
  },
}

export const sound_ways: readonly (readonly [Way, number])[] =
  [['well', 5], ['slow', 2], ['never', 2], ['fails', 2]]

// The pages that are open measure only noughts, as after the device was used for something else:
// for a while, or until they are loaded again.
export function pages_deaf(world: World, prng: Prng, { microphone, pages }: Device): void {
  for (const page of pages) microphone.deaf.add(page)
  measures_changed(world)
  if (prng.chance(0.5)) return
  world.clock.after(prng.between(500, 600_000), null, () => {
    for (const page of pages) microphone.deaf.delete(page)
  })
}

export function hearing_change(world: World, prng: Prng, { microphone }: Device): void {
  microphone.hearing = pick(prng, ['quiet', 'nought', 'busy', 'none', 'late'])
  world.clock.after(prng.between(100, 120_000), null, () => (microphone.hearing = 'speech'))
}

export const speech_steps: readonly Step[] = [talk, change]
