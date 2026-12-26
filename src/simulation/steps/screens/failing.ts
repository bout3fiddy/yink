// Each thing on the screen that sends something is pressed, and what it sends goes wrong once: it
// is lost, its answer is lost, it is refused, or it takes long. Then the page says so, or shows
// what the board has, which is what a page opened now shows; and the next press works. Where a
// press opens a field, something is written in it and sent, and those words are not lost either.

import { pick } from '../../outside/chance'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { rest, unmarked } from './conventions'
import { fresh_open, still } from './fresh'
import { things_end, things_make } from './named'
import { page_calm, path_some, until } from './pages'
import { differences, shown_read, type Part } from './shown'

const presses_max = 24
const sends_max = 9
const looks_max = 4
const late_ms = 20_000
const asked_ms = 400
const seen_ms_max = 6000

const refusal = (status: number, code: string, headers: Record<string, string> = {}) =>
  () => new Response(JSON.stringify({ code, message: 'This did not work.' }),
    { status, headers: { 'content-type': 'application/json', ...headers } })

type Fault = (send: () => Promise<Response>, world: World) => Promise<Response>
const faults: Readonly<Record<string, Fault>> = {
  'is lost': async () => { throw new TypeError('Load failed') },
  'is answered, and the answer is lost': async (send) => {
    await send()
    throw new TypeError('Load failed')
  },
  'is refused by 409': async () => refusal(409, 'conflict')(),
  'is refused by 429': async () => refusal(429, 'busy', { 'retry-after': '1' })(),
  'is refused by 500': async () => refusal(500, 'internal')(),
  'is refused by a word that is no JSON': async () => new Response('Bad gateway', { status: 502 }),
  'is answered late': async (send, world) => {
    await settled(world, late_ms)
    return send()
  },
}
// Whether it was done is not told by these.
const unsure = /^is answered/

// Words that tell somebody that a thing did not work, or not yet.
const told_so = new RegExp('\\b(not|cannot|can’t|couldn’t|didn’t|failed?|fails|lost|offline|' +
  'again|error|wrong|unable|no answer|waiting|unsent|retry|busy|problem|yet|later|trouble)\\b',
  'gi')
export const says = (text: string) => text.match(told_so)?.length ?? 0
// The parts of a page that say so, or say something in a whole sentence, as that there are as many
// as there can be. One may take the place of another.
const sentence = /^[A-Z]\S*( \S+){3,}\.$/
const troubles = (page: Page): ReadonlySet<string> => {
  const all = new Set<string>()
  const look = ({ words, parts }: Part): void => {
    if (says(words) > 0 || sentence.test(words)) all.add(words)
    parts.forEach(look)
  }
  look(shown_read(page).root)
  return all
}
// It may say it in the same words as the last time, which stood there still.
const failed_already = (words: string) => sentence.test(words) &&
  /\b(not|couldn’t|cannot|can’t|again)\b/i.test(words)
const says_more = (page: Page, before: ReadonlySet<string>): boolean =>
  [...troubles(page)].some((one) => !before.has(one) || failed_already(one))

type Sent = { readonly method: string; readonly path: string }

// What several things send alike is sent whatever is pressed: that a page tells where somebody is,
// or that they did something, nobody waits for.
const alike_max = 2
const senders = new WeakMap<World, Map<string, Set<string>>>()
function sent_by(world: World, path: string, label: string): boolean {
  const all = senders.get(world) ?? new Map<string, Set<string>>()
  senders.set(world, all)
  const labels = all.get(path) ?? new Set<string>()
  all.set(path, labels.add(label))
  return labels.size <= alike_max
}

// What a page tells of itself, and nobody waits for.
const beside = /\/(telemetry|follow|autosend|features)\b/

const known_quiet = new WeakMap<World, Set<string>>()
const quiet_of = (world: World): Set<string> => {
  const known = known_quiet.get(world) ?? new Set<string>()
  known_quiet.set(world, known)
  return known
}

// One page and what was tried there.
class Tries {
  readonly hand: Hand
  readonly tried = new Set<string>()
  sends = 0
  looks = 0
  // What was there before the last press. What came with it is tried first.
  before: ReadonlySet<Element> = new Set()

  constructor(readonly world: World, readonly prng: Prng, readonly page: Page) {
    this.hand = new Hand(world, page)
  }

  get gone(): boolean {
    return this.page.program.gone || this.page.closed
  }

  next(): Element | null {
    const quiet = quiet_of(this.world)
    const all = this.hand.pressables().filter((one) => one.closest('.tl-canvas') === null)
    const fresh = all.filter((one) => !this.tried.has(unmarked(one)))
    const some = fresh.filter((one) => !quiet.has(unmarked(one)))
    if (fresh.length === 0) return null
    const came = some.filter((one) => !this.before.has(one))
    this.before = new Set(all)
    if (came.length > 0 && came.length < some.length && this.prng.chance(0.7)) {
      return pick(this.prng, came)
    }
    return pick(this.prng, some.length > 0 ? some : fresh)
  }

  // A field that stands on the page by itself.
  field_next(): Element | null {
    const all = this.hand.writables().filter((one) => !this.tried.has(unmarked(one)))
    return all.length === 0 ? null : pick(this.prng, all)
  }

  // The field that is ready to be written in, when a press opened one.
  field(): Element | null {
    const { document } = this.hand
    return this.hand.writables().find((one) => one === document.activeElement) ?? null
  }

  press = (one: Element) => this.hand.press(one, this.page.device.touch ? 'touch' : 'mouse')

  // Does it with everything it sends going wrong. Gives what that was.
  async failed(one: Element, fault: Fault, act: () => Promise<unknown>): Promise<Sent[]> {
    const { world, page } = this
    const sent: Sent[] = []
    page.failing = async (request, send) => {
      const { pathname } = new URL(request.url)
      if (request.method === 'GET') return send()
      const path = pathname.replace(/[0-9a-f]{12,}/g, '…')
      if (sent_by(world, path, unmarked(one))) sent.push({ method: request.method, path })
      return fault(send, world)
    }
    await act()
    await settled(world, asked_ms)
    page.failing = null
    return sent
  }

  find(rule: string, words: string, detail: string): void {
    const { world, page } = this
    world.finding('a page does what it says', rule, words,
      `${detail}\n${page.device.name}, page ${page.number}, ${page.entry.url}`)
  }
}

// Where the page shows something else than one opened now, and says nothing of it.
export async function unlike(
  it: { readonly world: World; readonly page: Page; readonly gone: boolean },
): Promise<string[]> {
  const { world, page } = it
  const fresh = await fresh_open(world, page)
  const other = fresh.shown?.page ?? null
  let found: string[] = []
  if (other !== null) {
    await until(world, () => other.program.gone || other.connected().size > 0, seen_ms_max)
    await still(world, other)
    await until(world, () => {
      found = it.gone || other.program.gone ? []
        : differences(shown_read(page), shown_read(other)).map(({ where, was, is }) =>
          `${where}\nit shows:  ${was.slice(0, 500)}\nnew shows: ${is.slice(0, 500)}`)
      return found.length === 0
    }, seen_ms_max)
  }
  fresh.browser.program.finish({ code: 0, signal: null, error: null })
  return found
}

async function control_failed(it: Tries, one: Element): Promise<void> {
  const { world, prng, page } = it
  const label = unmarked(one)
  it.tried.add(label)
  const before = await rest(world, page)
  const told = troubles(page)
  if (it.gone || !one.isConnected) return
  const how = pick(prng, Object.keys(faults))
  const had = it.field()
  const sent = await it.failed(one, faults[how]!, () => it.press(one))
  if (sent.length === 0) {
    const field = it.field()
    if (field !== null && field !== had) return field_failed(it, field, label)
    return void quiet_of(world).add(label)
  }
  quiet_of(world).delete(label)
  const [first] = sent
  if (!beside.test(first!.path)) it.sends += 1
  const what = `${first!.method} ${first!.path}`
  world.note(`${page.device.name}, page ${page.number}: ${label} sends ${what}, which ${how}`)
  if (how === 'is answered late') await settled(world, late_ms)
  const after = await rest(world, page)
  if (it.gone || says_more(page, told)) return
  if (after === before && !unsure.test(how) || it.looks >= looks_max) return
  it.looks += 1
  // What was so before is not of this press.
  const [apart] = await unlike(it)
  if (apart === undefined || it.gone) return
  if (says_more(page, told)) return
  it.find(`nothing is said of what went wrong: ${label}`, `${label} was pressed, what it sent ${
    how}, and the page neither says so nor shows what the board has.`,
  `${sent.map(({ method, path }) => `${method} ${path}`).join('\n')}\n${apart}`)
}

// Whether some words stand on the page, also in a field.
const stands = (hand: Hand, words: string): boolean => {
  const fields = [...hand.document.querySelectorAll('input,textarea')]
  return (hand.document.body.textContent ?? '').includes(words) ||
    fields.some((one) => (one as HTMLInputElement).value.includes(words))
}

// Something is written where a press opened a field, and sent by the key that ends a line.
async function field_failed(it: Tries, field: Element, label: string): Promise<void> {
  const { world, prng, page, hand } = it
  const words = `so ${prng.below(1e6).toString(36)}`
  const keys = new Keys(hand)
  await keys.write(words, 'keys', 5)
  await rest(world, page)
  const before = troubles(page)
  if (it.gone || !stands(hand, words)) return
  const how = pick(prng, Object.keys(faults).filter((name) => !unsure.test(name)))
  let said = false
  const looks = async () => {
    await keys.key('Enter')
    for (let look = 0; look < 12 && !it.gone; look += 1) {
      await settled(world, 150)
      said ||= says_more(page, before)
    }
  }
  const sent = await it.failed(field, faults[how]!, looks)
  const waited = sent.filter(({ path }) => !beside.test(path))
  if (it.gone || waited.length === 0) return
  it.sends += 1
  world.note(`${page.device.name}, page ${page.number}: words after ${label} are sent by ${
    waited[0]!.path}, which ${how}: ${said ? 'said' : 'not said'}`)
  if (said || stands(hand, words)) return
  it.find(`words are lost: ${label}`, `What was written after a press on ${label} was not ` +
    'kept, as what sent it went wrong. It is gone from the page, which says nothing of it.',
  `${waited.map(({ method, path }) => `${method} ${path}`).join('\n')}, which ${how}`)
}
// Whether anything comes of a press.
export async function does_something(
  { world, page, hand }: { world: World; page: Page; hand: Hand }, one: Element,
  press: () => Promise<unknown>,
): Promise<boolean> {
  const before = shown_read(page).text
  const asked = page.asked_count
  await press()
  return until(world, () => page.program.gone || page.closed || page.asked_count > asked ||
    shown_read(page).text !== before || !hand.pressables().includes(one), seen_ms_max)
}

// Pressed again, with nothing wrong, it sends once more, or was done after all.
async function again_works(it: Tries, one: Element): Promise<void> {
  const { world, page, hand } = it
  if (it.gone || !hand.pressables().includes(one)) return
  const label = unmarked(one)
  const before = shown_read(page).text
  const refused = page.refused_count
  if (!(await does_something({ world, page, hand }, one, () => it.press(one)))) {
    return it.find(`stops working once it went wrong: ${label}`, `What ${label} sent went wrong ` +
      'once, and now nothing happens when it is pressed.', before.slice(0, 800))
  }
  await rest(world, page)
  if (page.refused_count > refused) world.note(`${label} is refused when it is pressed again`)
}

async function all_failed(it: Tries): Promise<void> {
  const { world, prng, hand } = it
  // What is wrong already is told elsewhere.
  if ((await unlike(it)).length > 0) return
  for (let count = 0; count < presses_max && it.sends < sends_max && !it.gone; count += 1) {
    const one = it.next()
    if (one === null) {
      const before = hand.pressables().length
      await hand.act(() => {})
      await new Keys(hand).key('Escape')
      await settled(world, 300)
      if (it.gone || hand.pressables().length === before) return
      continue
    }
    const sends = it.sends
    const field = prng.chance(0.25) ? it.field_next() : null
    if (field !== null) {
      it.tried.add(unmarked(field))
      await it.press(field)
      if (it.field() === field) await field_failed(it, field, unmarked(field))
      continue
    }
    await control_failed(it, one)
    if (it.sends > sends && prng.chance(0.7)) await again_works(it, one)
  }
}

const fails_once: Step = {
  name: 'each thing a page sends goes wrong once', weight: 2.5, calm: 4,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, ({ has_road }) => !has_road,
      () => path_some(world, prng))
    if (page === null) return
    page.device.hand = true
    const made = await things_make(world, ['to-do', 'project', 'board', 'workflow'])
    const it = new Tries(world, prng, page)
    try {
      await all_failed(it)
    } finally {
      page.failing = null
      page.device.hand = false
      await things_end(world, made)
    }
    world.note(`${it.tried.size} controls pressed, ${it.sends} sent something, ${it.looks} looks`)
  },
}

export const failing_steps: readonly Step[] = [fails_once]
