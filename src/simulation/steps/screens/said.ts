// What people say to a page, against what comes of it. All they say while the page shows that it
// records goes where they sent it, each moment once and in order. What they say while it rests
// goes nowhere.

import type { Page } from '../../screen/page'
import { moment_ms, moments_in, type Moment } from '../../screen/speaking'
import type { Mark } from '../../world/marks'
import type { World } from '../../world/world'
import { marks_out, shown_read } from './shown'

// One time that a person talks to a page, as they saw it.
export type Talk = {
  readonly page: Page
  readonly mark: Mark
  // When the page showed that it recorded, without the person's pauses. The last may still go on.
  readonly parts: { readonly from_ms: number; to_ms: number }[]
  // How often something had happened to the microphone as it began, and whether the page had any
  // way all the time to tell how loud it is.
  readonly changes: number
  measured: boolean
  sent: boolean
  // What makes it impossible to say what must come of it.
  spoiled: string | null
}

// Sound that left a page: a message, or a stretch of talk beside a drawing, in its pieces.
type Left = {
  readonly page: Page
  readonly name: string
  readonly pieces: Map<number, readonly Moment[]>
  kept: boolean
}

type Said = { readonly talks: Talk[]; readonly left: Map<string, Left> }
const known = new WeakMap<World, Said>()
function said_of(world: World): Said {
  const said = known.get(world) ?? { talks: [], left: new Map() }
  known.set(world, said)
  return said
}

// A page shows that it records a moment after it does, and a press takes a moment to be felt.
const begin_ms = 400
const end_ms = 200
// How much may be missing or double where one recording ends and the next begins.
const seam_most = 3
// Shorter ones say little of their length and bars.
const long_enough = 40

const never_ms = Number.MAX_SAFE_INTEGER

// Whether a page has any way now to tell how loud its microphone is.
export function measures(page: Page): boolean {
  const { deaf, calls, reads } = page.device.microphone
  return !deaf.has(page) || calls === 'well' || reads === 'well'
}

export function talk_begun(world: World, page: Page, mark: Mark): Talk {
  const { changes } = page.device.microphone
  const measured = measures(page)
  const talk = { page, mark, parts: [], changes, measured, sent: false, spoiled: null }
  said_of(world).talks.push(talk)
  return talk
}

export function part_begun(world: World, talk: Talk): void {
  talk.measured &&= measures(talk.page)
  talk.parts.push({ from_ms: world.clock.elapsed_ms(), to_ms: never_ms })
}

// Whether one went on until now, or until the page was last seen to record.
export function part_ended({ parts }: Talk, to_ms: number): boolean {
  const last = parts.at(-1)
  if (last?.to_ms !== never_ms) return false
  last.to_ms = to_ms
  return true
}

// Something became of how a page measures sound: whoever talks to it goes on.
export function measures_changed(world: World): void {
  for (const talk of said_of(world).talks) {
    if (talk.parts.at(-1)?.to_ms === never_ms) talk.measured &&= measures(talk.page)
  }
}

// How the person ended it. What was thrown away is kept nowhere, unless a part of it went before.
const thrown_ms = 3000
export function talk_over(world: World, talk: Talk, how: 'sent' | 'gone'): void {
  if (talk.page.device.microphone.changes !== talk.changes) talk.spoiled ??= 'it changed'
  if (how === 'sent') return void (talk.sent = true)
  world.clock.after(thrown_ms, null, () => {
    const { device } = talk.page
    const went = [...said_of(world).left.values()].some((one) =>
      one.page.device === device && moments_of(one).some(({ at }) => at * moment_ms >=
        (talk.parts[0]?.from_ms ?? 0)))
    if (!went) talk.mark.nowhere = 'into a recording that was thrown away'
  })
}

// The person did something at the page that takes back what they said.
const takes_back = /\b(discard|remove|delete|cancel|clear|end|new)\b/i
export function talks_taken_back(world: World, page: Page, pressed: string): void {
  if (!takes_back.test(pressed)) return
  for (const talk of said_of(world).talks) {
    if (talk.page === page) talk.spoiled ??= `“${pressed}” was pressed`
  }
}

const sound_of = (audio: string) => new Uint8Array(Buffer.from(audio, 'base64'))

// Sound as it leaves a page, ahead of its message, too. No word of it is one that nobody was to
// hear.
export function sound_leaves(world: World, page: Page, audio: string): void {
  for (const mark of world.marks.in(Buffer.from(sound_of(audio)).toString('latin1'))) {
    if (mark.nowhere === undefined) continue
    world.finding('nobody sees what is not theirs', `sent: said ${mark.nowhere}`,
      `A page sends words that were said ${mark.nowhere}.`,
      `${mark.word}\n${page.device.name}, page ${page.number}`)
  }
}

export type Sound = { readonly name: string; readonly piece: number; readonly audio: string }

// What a page gives the board for good. Told once the board has it.
export function sound_given(world: World, page: Page, { name, piece, audio }: Sound): () => void {
  sound_leaves(world, page, audio)
  const { left } = said_of(world)
  const one = left.get(name) ?? { page, name, pieces: new Map(), kept: false }
  left.set(name, one)
  one.pieces.set(piece, moments_in(sound_of(audio)))
  order_check(world, one)
  return () => (one.kept = true)
}

const moments_of = ({ pieces }: Left): Moment[] =>
  [...pieces].sort(([a], [b]) => a - b).flatMap(([, moments]) => [...moments])

function order_check(world: World, one: Left): void {
  const all = moments_of(one)
  const wrong = all.findIndex(({ at }, n) => n > 0 && at <= all[n - 1]!.at)
  if (wrong === -1) return
  world.finding('done once, in order', 'a recording is not in order',
    'A recording holds what was said twice, or in another order.',
    `${one.name}: after ${all[wrong - 1]!.at} comes ${all[wrong]!.at}\n${where(one.page)}`)
}

const where = ({ device, number, entry }: Page) => `${device.name}, page ${number}, ${entry.url}`

// What a message tells of its recording, against the recording.
export function told_check(
  world: World, page: Page, audio: string, seconds: number, peaks: readonly number[],
): void {
  const all = moments_in(sound_of(audio))
  // Whoever slept meanwhile may count that time, and heard nothing in it.
  const slept = page.device.browser.computer.sleeps.some((one) => one.until_ms > page.opened_ms)
  if (all.length < long_enough || slept) return
  const long = all.length * moment_ms / 1000
  if (Math.abs(seconds - long) > Math.max(1.5, long * 0.1)) {
    world.finding('every page shows what it was told', 'a recording of another length',
      'A message says that its recording has another length than it has.',
      `it says ${seconds} s and has ${long} s\n${where(page)}`)
  }
  const share = (one: number) => one / Math.max(1, peaks.length)
  const high = share(peaks.filter((peak) => peak > 2).length)
  const voices = all.filter(({ holds }) => holds === 'voice').length / all.length
  const none = all.every(({ holds }) => holds === 'none')
  const measured = said_of(world).talks.filter((talk) => talk.page === page).at(-1)?.measured
  if (peaks.length === 0 || measured !== true) return
  const wrong = voices > 0.95 && high < 0.5 ? 'flat, though somebody talked all along'
    : none && high > 0.1 ? 'high, though there was no sound at all' : null
  if (wrong === null) return
  world.finding('every page shows what it was told', `the bars of a recording are ${wrong}`,
    `The bars of a recording are ${wrong}.`, `${peaks.join(' ')}\n${long} s\n${where(page)}`)
}

const all_said = (talk: Talk): Set<number> => {
  const { device, hidden_at, world: { clock } } = talk.page
  const now_ms = clock.elapsed_ms()
  const slept = (at: number) => device.browser.computer.sleeps.some(({ at_ms, until_ms }) =>
    at * moment_ms > at_ms - end_ms && at * moment_ms < until_ms + begin_ms)
  const said = new Set<number>()
  for (const { from_ms, to_ms } of talk.parts) {
    // What is held in the hand stops recording as it is put away.
    const away_ms = device.touch ? hidden_at.find((at_ms) => at_ms > from_ms) ?? never_ms : never_ms
    const [begin, end] = [from_ms + begin_ms, Math.min(to_ms, away_ms, now_ms) - end_ms]
    if (end <= begin) continue
    for (const { at, holds } of moments_in(Buffer.from(device.microphone.speaking.text(begin,
      end), 'latin1'))) if (holds === 'voice' && !slept(at)) said.add(at)
  }
  return said
}

// What a page still has of a recording, and shows.
const has_it = /\b(voice message|recording|take)\b/i
const begins = /^record\b/i
const still_there = (page: Page) => [shown_read(page).text,
  ...[...page.window.document.querySelectorAll('[aria-label]')]
    .map((one) => one.getAttribute('aria-label')!)]
  .some((words) => has_it.test(words) && !begins.test(words))

function lost_check(world: World, talk: Talk, left: readonly Left[]): void {
  const { page } = talk
  if (!talk.sent || talk.spoiled !== null || !talk.measured || page.program.gone) return
  const own = left.filter((one) => one.page.device === page.device && one.kept)
  const there = new Set(own.flatMap((one) => moments_of(one).map(({ at }) => at)))
  const lost = [...all_said(talk)].filter((at) => !there.has(at))
  if (lost.length <= seam_most * (1 + own.length) || still_there(page)) return
  world.finding('what was asked for is done', 'said and not sent',
    'What a person said to a page while it showed that it recorded is not in what was sent.',
    `${talk.mark.word}: ${lost.length} tenths of a second, from ${lost[0]} to ${lost.at(-1)}, of ${
      all_said(talk).size}\nsent: ${own.map((one) => `${one.name} ${moments_of(one).length}`)
      .join(', ') || 'nothing'}\nparts: ${JSON.stringify(talk.parts)}\n${where(page)}\n${
      marks_out(shown_read(page).text).slice(0, 600)}`)
}

const is_take = ({ name }: Left) => name.startsWith('take ')

function twice_check(world: World, left: readonly Left[]): void {
  const first = new Map<string, Left>()
  const twice = new Map<string, number>()
  for (const one of left) {
    if (!one.kept) continue
    for (const { at, holds } of moments_of(one)) {
      const key = `${one.page.device.name} ${at}`
      const other = first.get(key) ?? one
      first.set(key, other)
      // Whoever talks to a drawing while the chat still records says it to both.
      if (other === one || holds !== 'voice' || is_take(other) !== is_take(one)) continue
      const pair = `${other.name} and ${one.name}`
      twice.set(pair, (twice.get(pair) ?? 0) + 1)
    }
  }
  for (const [pair, count] of twice) {
    if (count <= seam_most) continue
    world.finding('done once, in order', 'said once and sent twice',
      'What a person said once is in two messages.', `${count} tenths of a second: ${pair}`)
  }
}

// Measures of sound, recorders and readers of files are let go of with the recording they are for.
const sounding_most = { contexts: 4, recorders: 0, reads: 8 }
const sounding_most_while = { contexts: 8, recorders: 8, reads: 12 }
export function sounding_check(world: World, page: Page, records: boolean): void {
  const most = records ? sounding_most_while : sounding_most
  for (const what of ['contexts', 'recorders', 'reads'] as const) {
    if (page.sounding[what] <= most[what]) continue
    world.finding('nothing piles up', `sound: ${what}${records ? ' while it records' : ''}`,
      `A page has ${what} of sound that nothing on it is for any more.`,
      `${JSON.stringify(page.sounding)}\n${where(page)}`)
  }
}

// Once everything has come to rest.
export function said_check(world: World): void {
  const { talks, left } = said_of(world)
  const all = [...left.values()]
  twice_check(world, all)
  for (const talk of talks.splice(0)) lost_check(world, talk, all)
}
