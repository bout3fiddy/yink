// What must hold of pages in a quiet time, when all trouble is over: no page fell over, none waits
// for ever, and one that lived through it all shows what a page opened just now shows.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Device } from '../../screen/device'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import { key_of } from '../../world/findings'
import { settled, type Check } from '../../world/run'
import type { World } from '../../world/world'
import { conventions_check, parts_check } from './conventions'
import { link_check } from './links'
import { valued_check } from './valued'
import { fresh_open, still, still_ms_max } from './fresh'
import { label_of } from './hands'
import { storage_state } from './life'
import { devices, page_shown, until } from './pages'
import { unshown } from './views'
import { said_check, sounding_check } from './said'
import { differences, marks_out, shown_read, type Difference } from './shown'
import { visits_check } from './visited'

// Each page looked at costs another one opened: mostly one is, and now and then two.
const second_chance = 0.3
// Long enough for a page that asks again by itself, now and then.
const patience_ms = 45_000
const looks_max = 4
const view_ms_max = 20_000
const looks_through = 4
// A link opens one more page, which costs as much as all the looks before it.
const link_chance = 0.4

const page_words = (page: Page) => {
  const { person } = page.device.browser
  const path = new URL(page.entry.url).pathname.replace(/^\/s\/.+/, '/s/…')
  return `${person.kind === 'you' ? 'the person' : `a ${person.kind}`} at ${path}`
}

// What a person ends who is done with a page: what they started there, and a question about it.
// Where the page says it could not open the board and offers to load it again, they do that.
const ends = '.notice__reload,.scripts__marker[aria-pressed="true"],.sketch__actions button,' +
  '.sketch__handle[aria-label="Done"]'
const ends_max = 12

async function all_ended(world: World, device: Device): Promise<Page | null> {
  for (let at = 0; at < ends_max; at += 1) {
    const page = page_shown(device)
    if (page === null) return null
    const hand = new Hand(world, page)
    const one = hand.pressables().find((element) => element.matches(ends))
    if (one === undefined) return page
    world.note(`${device.name}, page ${page.number}: ends ${one.getAttribute('aria-label') ??
      one.textContent}`)
    await hand.press(one, device.touch ? 'touch' : 'mouse')
    await until(world, () => device.shown?.loading !== true, still_ms_max)
    await settled(world, 500)
  }
  return page_shown(device)
}

async function page_check(world: World, prng: Prng, device: Device): Promise<void> {
  const page = await all_ended(world, device)
  if (page === null) return
  // One that is put away while it loads may never get its first script. The person loads it again.
  if (!(await until(world, () => page.started || page.program.gone, still_ms_max))) {
    page.unstarted = true
    return
  }
  await still(world, page)
  if (page.program.gone || device.shown?.page !== page) return
  if (broken_check(world, page)) return
  await parts_check(world, page, true)
  const fresh = await fresh_open(world, page)
  const refused = fresh.shown?.page?.unstarted === true
  const other = refused ? null : page_shown(fresh)
  if (refused) await refused_check(world, page)
  else if (other === null) {
    const why = fresh.shown?.unloaded ?? fresh.shown?.page?.said.at(-1)?.words ?? ''
    world.note(`a fresh page of ${device.name} does not open: ${why.slice(0, 200)}`)
  } else {
    await still(world, other)
    const both = () => !page.program.gone && !other.program.gone
    if (both() && await connected_check(world, page, other)) {
      await same_check(world, page, other)
      if (both()) piles_check(world, page, other)
      if (both()) await microphone_check(world, page)
      if (both()) await views_check(world, page)
    }
    if (!other.program.gone) await looked_through(world, prng, other)
  }
  fresh.browser.program.finish({ code: 0, signal: null, error: null })
}

// A new page may be refused, as when an invite ran out. One open since before then must close too.
async function refused_check(world: World, page: Page): Promise<void> {
  const closed = () => page.program.gone || page.connected().size === 0
  if (await until(world, closed, patience_ms)) return
  world.finding('nobody sees what is not theirs', `still open: ${page_words(page)}`,
    `A page is still connected to the board, to ${page_words(page)}, and a new one is refused.`,
    shown_read(page).text.slice(0, 800))
}

// Whether there is nothing on it to compare.
export function broken_check(world: World, page: Page): boolean {
  const document = page.window.document as unknown as Document
  const hand = new Hand(world, page)
  const look = hand.look()
  const { text } = shown_read(page)
  const said = page.said.filter(({ how }) => how !== 'console.warn').slice(-5)
    .map(({ how, words }) => `${how}: ${words}`).join('\n')
  // A page that fell over is empty from then on: its error was told already.
  const fell = page.said.some(({ words }) => /React error \(/.test(react_named(words)))
  if (text.length < 3 && hand.canvas() === null && fell) {
    page.unstarted = true
    return true
  }
  if (text.length < 3 && hand.canvas() === null) {
    world.finding('the rest keeps working', `a blank page: ${page_words(page)}`,
      `A page shows nothing at all, to ${page_words(page)}.`,
      `${said}\n${document.body.innerHTML.slice(0, 600)}\n${page.device.name}, page ${
        page.number}, ${page.entry.url}`)
    page.unstarted = true
    return true
  }
  const error = document.querySelector('[class*="error-boundary"],[class*="error__"]')
  if (error !== null && look.drawn(error)) {
    world.finding('the rest keeps working', 'an error screen',
      'A page shows an error in place of the board.',
      `${error.textContent?.slice(0, 500)}\n${said}`)
  }
  // How long an agent works is its own affair, which steps/agents looks at. A recording it is to
  // hear waits for it to come back, and for what it does before.
  const away = document.querySelector('.chat__switch[data-present="false"]') !== null
  const agents = `.chat__task,.chat__answer${away ? ',.chat__heard' : ''}`
  const waits = (one: Element) => one.matches('.chat__heard') &&
    one.closest('li')?.querySelector('.chat__mark[data-ended="false"]') != null
  const busy = [...document.querySelectorAll('[aria-busy="true"],[role="progressbar"]')]
    .find((one) => look.drawn(one) && one.closest(agents) === null && !waits(one))
  if (busy !== undefined) {
    const name = marks_out(label_of(busy))
    world.finding('the rest keeps working', `busy for ever: ${name}`,
      `A page still says it is busy (${name}), long after all trouble ended.`,
      `${page.entry.url}\n${text.slice(0, 1500)}`)
  }
  const front = hand.front(look)
  if (front !== null && hand.pressables().length === 0) {
    world.finding('the rest keeps working', `no way back: ${front.getAttribute('class')}`,
      'Something covers the page, and nothing in it can be pressed.',
      (front.textContent ?? '').slice(0, 500))
  }
  return false
}

// Questions go over this one, and for a while the plain way when it cannot be opened
// (src/client/held_fetch.ts).
const held_path = '/api/held'

// A page that could not be opened in time says so, and waits for the person to load it anew.
const anew = /^\s*(reload|retry|try again)\b/i

// Whether it is connected as one opened now is. Without that, all it shows is old.
async function connected_check(world: World, page: Page, fresh: Page): Promise<boolean> {
  const all = () => {
    const now = page.connected()
    return [...fresh.connected()].every((path) => now.has(path) || path === held_path)
  }
  if (await until(world, all, patience_ms)) return !page.program.gone
  // It may offer that under a sheet that is open just now.
  const offers = [...page.window.document.querySelectorAll('button')]
    .some((one) => anew.test(one.textContent ?? ''))
  if (offers) return false
  const after = page.clock_back ? ', after its clock was set back' : ''
  world.finding('the rest keeps working', `not connected again: ${page_words(page)}${after}`,
    `A page is not connected to the board any more, to ${page_words(page)}${after}.`,
    shown_read(page).text.slice(0, 800))
  return false
}

// Whether a page holds something back by its own choice, until somebody does what anybody would:
// closes the sheet that lies over the rest, or looks at the page again after a feature was
// switched, which it asks for as it is looked at (src/client/features_data.ts).
async function let_on(world: World, page: Page, fresh: Page): Promise<boolean> {
  const hand = new Hand(world, page)
  const features = (one: Page) => one.heard.get('/api/features')?.text
  const covered = (one: Page) => new Hand(world, one).front() !== null ||
    one.window.document.querySelector('.bottom-sheet') !== null
  const over = covered(page) && !covered(fresh)
  const switched = features(page) !== features(fresh)
  if (over) await new Keys(hand).key('Escape')
  if (switched) {
    page.device.awake_set(false)
    await settled(world, 200)
    page.device.awake_set(true)
  }
  return over || switched
}

async function same_check(world: World, page: Page, fresh: Page): Promise<void> {
  let found: Difference[] = []
  for (let at = 0; at < looks_max; at += 1) {
    if (page.program.gone || fresh.program.gone) return
    found = differences(shown_read(page), shown_read(fresh))
    world.comparison('fresh page')
    if (found.length === 0) return
    await settled(world, patience_ms / looks_max)
  }
  if (await let_on(world, page, fresh)) {
    await still(world, page)
    if (page.program.gone || fresh.program.gone) return
    found = differences(shown_read(page), shown_read(fresh))
  }
  for (const { where, was, is } of found.slice(0, 3)) {
    world.finding('every page shows the same', `not the same: ${where}`,
      `A page that lived on shows something else than one opened now, to ${page_words(page)}, in ${
        where.split(' > ').at(-1)}.`,
      `${where}\nit shows:  ${was.slice(0, 700)}\nnew shows: ${is.slice(0, 700)}\n${page.device.name
      }, page ${page.number}, ${page.entry.url}`)
  }
}

// What a view knows it shows, when all has come to rest. Each view tells for itself what that is.
async function views_check(world: World, page: Page): Promise<void> {
  visits_check(world, page)
  const now = () => unshown(page, new Hand(world, page).look())
  await until(world, () => page.program.gone || now().length === 0, view_ms_max)
  if (page.program.gone) return
  const told = new Set<string>()
  for (const { view, what, told: words, here } of now()) {
    if (told.has(`${view} ${what}`)) continue
    told.add(`${view} ${what}`)
    world.finding('every page shows what it was told', `not shown in ${view}: ${what}`,
      `A page was told ${what} and does not show it in ${view}, to ${page_words(page)}.`,
      `told: ${words}\nshown: ${here?.textContent?.slice(0, 600) ?? 'nothing of the kind'}\n${
        page.device.name}, page ${page.number}, ${page.entry.url}\nrefused last: ${
        [...page.refused].map((one) => one.join(' ')).join(', ')}`)
  }
}

// A person looks through the parts of the page that was just opened, one after another.
const ways_on = '.home__settings,.todo__tab,.workflows__open,.todo__open,.lines__row,' +
  '.settings__row,.chat-toggle__button,.chat__switch,.rail-toggle,[aria-label="Home"],' +
  '.workflow-sheet__run-open,.yes__line button,.rail__place'
// It looks, and changes nothing.
const choice = '[role="radio"],[role="switch"],[aria-pressed],[aria-checked]'
async function looked_through(world: World, prng: Prng, page: Page): Promise<void> {
  await views_check(world, page)
  await conventions_check(world, prng, page)
  for (let at = 0; at < looks_through && !page.program.gone; at += 1) {
    const hand = new Hand(world, page)
    const all = hand.pressables().filter((one) => one.matches(ways_on) && !one.matches(choice))
    if (all.length === 0) return
    const kinds = [...new Set(all.map((one) => one.getAttribute('class')))]
    const kind = pick(prng, kinds)
    const one = pick(prng, all.filter((each) => each.getAttribute('class') === kind))
    world.note(`${page.device.name}, page ${page.number}: looks into ${label_of(one)}`)
    await hand.press(one, page.device.touch ? 'touch' : 'mouse')
    await settled(world, 1500)
    if (!page.program.gone) await views_check(world, page)
    await conventions_check(world, prng, page)
  }
  if (!page.program.gone) await valued_check(world, prng, page)
  if (!page.program.gone && prng.chance(link_chance)) await link_check(world, prng, page)
}

// A page that shows nothing of a recording does not listen either.
const listens = new RegExp('\\b(recording|talking|listening|carry on)\\b|' +
  '^(discard|stop|done|cancel|pause)$', 'i')
export async function microphone_check(world: World, page: Page): Promise<void> {
  // Another page of the same device may listen, and shows it.
  const open = () => page.device.microphone.open_on(page)
  // The lasso is marked while it listens (src/client/tool_strip.tsx), also behind the shade of
  // something that lies over the board.
  const shows = () => {
    const hand = new Hand(world, page)
    const look = hand.look()
    return hand.pressables().some((one) => listens.test(label_of(one))) ||
      [...hand.document.querySelectorAll('[data-listening="true"]')].some((one) => look.drawn(one))
  }
  // Said in words beside what is being said, but not of a recording that somebody else hears.
  const says = () => /\b(listening|recording…)/i.test(
    shown_read(page).text.replace(/listening to the recording/gi, ''))
  const quiet = () => page.program.gone || open() === 0 || shows() || says()
  if (await until(world, quiet, patience_ms)) {
    if (page.program.gone) return
    const done = () => page.program.gone || page.sounding.recorders === 0
    await until(world, done, patience_ms)
    return sounding_check(world, page, open() > 0)
  }
  world.finding('the rest keeps working', 'a microphone stays on',
    'A page goes on listening to the microphone and shows nothing of it.',
    `${open()} open\n${shown_read(page).text.slice(0, 800)}`)
}

const least = { timers: 12, 'watched elements': 30, 'live connections': 2 }

// What a page holds on to grows with what it shows, not with how long it is open.
function piles_check(world: World, page: Page, fresh: Page): void {
  const counts = (one: Page) => ({
    timers: one.timers.lasting(),
    'watched elements': one.window.__layout.watched(),
    'live connections': world.network.sockets_open(one.program),
  })
  const [was, is] = [counts(page), counts(fresh)]
  for (const name of Object.keys(was) as (keyof typeof was)[]) {
    const most = is[name] * (name === 'watched elements' ? 3 : 1) + least[name]
    if (was[name] <= most) continue
    world.finding('the rest keeps working', `piles up: ${name}`,
      `A page long open holds ${was[name]} ${name}, and a new one ${is[name]}.`,
      `${page.entry.url}\n${name === 'timers' ? page.timers.told() : ''}`)
  }
}

export const screens_check: Check = async (world, prng) => {
  const all = devices(world)
  for (const device of all) {
    storage_state(device, 'open')
    device.online_set(true)
    device.microphone.hearing = 'speech'
    device.microphone.given_back()
  }
  const first = all.length === 0 ? 0 : prng.below(all.length)
  const count = prng.chance(second_chance) ? 2 : 1
  for (const device of [...all.slice(first), ...all.slice(0, first)].slice(0, count)) {
    device.used()
    await until(world, () => device.shown?.loading !== true, still_ms_max)
    await page_check(world, prng, device)
  }
  said_check(world)
}

// What a request given up, or a network that is gone, leaves unanswered in the page's own console
// is not seen by anybody.
const unnoticed = /^(TypeError: Load failed|AbortError|TimeoutError|DOMException.*abort)/i

// Packed for use, React gives its errors by number, and a finding's name holds none.
const react_errors: Record<string, string> = {
  31: 'an object cannot be shown', 130: 'no such part', 185: 'updates without end',
  300: 'fewer hooks than before', 301: 'renders without end', 310: 'more hooks than before',
}
const react_named = (words: string) => words.replace(
  /Minified React error #(\d+)[^\n]*?( in \w+)?(?=\n|$)/, (_, number: string, part = '') =>
    `React error (${react_errors[number] ?? [...number].join(' ')})${part}`)

function endless_told(world: World, page: Page, words: string): void {
  const [, ...where] = words.split('\n')
  const place = where.find((line) => line.startsWith('src/')) ?? where[0] ?? ''
  world.finding('the rest keeps working', `a page goes round for ever at ${place.split(':')[0]}`,
    'A page never comes to rest: it does the same again and again, and answers nothing.',
    `${where.join('\n')}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
}

// What a page fails at again and again, as fast as this, does not end by itself.
const fails_max = 40
const minute_ms = 60_000

// How often a page wrote the same error in this minute, by its words.
type Failed = { minute: number; readonly counts: Map<string, number> }

function failing_check(world: World, failed: Failed, page: Page, words: string): void {
  const minute = Math.floor(world.clock.elapsed_ms() / minute_ms)
  if (failed.minute !== minute) failed.counts.clear()
  failed.minute = minute
  const what = marks_out(key_of(words.split('\n')[0] ?? ''))
  const count = (failed.counts.get(what) ?? 0) + 1
  failed.counts.set(what, count)
  if (count !== fails_max) return
  world.finding('the rest keeps working', `fails again and again: ${what}`,
    `A page fails at the same thing ${fails_max} times within a minute: ${what}`,
    `${words.slice(0, 2000)}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
}

export function errors_watch(world: World): void {
  const failed = new WeakMap<Page, Failed>()
  screens_of(world).on_said = (page, how, said) => {
    const words = react_named(said)
    if (how !== 'console.warn') {
      const own_count = failed.get(page) ?? { minute: 0, counts: new Map<string, number>() }
      failed.set(page, own_count)
      failing_check(world, own_count, page, words)
    }
    if (how === 'unhandledrejection' && unnoticed.test(words)) return
    if (how === 'endless') return endless_told(world, page, words)
    const own = how === 'error' || how === 'unhandledrejection' || how === 'script'
    if (!own && !/Maximum update depth|React error \(/.test(words)) return
    const [first = '', ...where] = words.split('\n')
    const place = where.find((line) => line.startsWith('src/')) ?? where[0] ?? ''
    world.finding('no page falls over', `a page’s error: ${marks_out(key_of(first))} at ${
      place.split(':')[0]}`,
    `A page had an error nobody caught (${how}): ${key_of(first)}`,
    `${words.slice(0, 3000)}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
  }
}
