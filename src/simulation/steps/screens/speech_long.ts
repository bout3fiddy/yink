// One person says one thing after another to one page, and much happens to the microphone, the
// page and what is around it meanwhile. One recording now and then hardly ever meets what the one
// before it left behind, or what becomes of a microphone as it is used.

import { pick, pick_weighted } from '../../outside/chance'
import type { Device } from '../../screen/device'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { board_some } from '../agents/life'
import { at_page, press_some } from './hands'
import { board_of, devices, loaded, page_shown, until } from './pages'
import { measures_changed } from './said'
import { hearing_change, pages_deaf, sound_ways, talked, type Into } from './speech'

const turns = { least: 5, most: 12 } as const
const back_ms_max = 20_000

// A page of a board on a device that may give it a microphone, or one opened there.
async function page_that_hears(world: World, prng: Prng): Promise<Page | null> {
  const there = devices(world).filter(({ secure, browser }) =>
    secure && browser.person.kind === 'you')
  const pages = there.map(page_shown).filter((page) => page !== null)
  const boards = pages.filter((page) => board_of(page) !== null)
  if (boards.length > 0) return pick(prng, boards)
  // Calm steps are taken in runs without pages too, which stay without.
  if (world.calm && devices(world).length === 0) return null
  const board = await board_some(world, prng, world.stage)
  if (board === null) return null
  const all = world.browsers.filter(({ person, site, origin, computer, program }) =>
    person.kind === 'you' && site === origin && !program.gone && computer.asleep_until_ms <=
      world.clock.elapsed_ms())
  const secure = all.map((browser) => screens_of(world).device(browser))
    .filter((device) => device.secure && !device.hand)
  if (secure.length === 0) return null
  const device = pick(prng, secure)
  const tab = device.shown
  if (tab === null) return loaded(world, device.tab_open(`/s/${board}`))
  tab.open(`/s/${board}`)
  return loaded(world, tab)
}

// What may become of a microphone or a page while somebody talks. Of these a recording comes out
// whole, or with what was heard until then.
type Happens = (world: World, prng: Prng, device: Device) => void

// Another app is before the page for a while, or the screen is off.
const put_away: Happens = (world, prng, device) => {
  device.awake_set(false)
  world.clock.after(prng.between(10, pick(prng, [400, 5000, 60_000])), null,
    () => device.browser.program.gone || device.used())
}

// Back from another app, the page's own measure of sound gives only noughts, and every other way
// to tell how loud it is does so well or badly.
const deaf: Happens = (world, prng, device) => {
  pages_deaf(world, prng, device)
  device.microphone.reads = pick_weighted(prng, sound_ways)
  device.microphone.calls = pick_weighted(prng, sound_ways)
  measures_changed(world)
}

const taken: Happens = (world, prng, { microphone }) => {
  microphone.taken(false)
  world.clock.after(prng.between(10, 20_000), null, () => microphone.given_back())
}

const lost: Happens = (_, __, { microphone }) => microphone.taken(true)

const happens_calm: readonly (readonly [Happens | null, number])[] =
  [[null, 5], [deaf, 3], [put_away, 1.5]]
const happens_else: readonly (readonly [Happens | null, number])[] = [
  [null, 3], [deaf, 3], [put_away, 2], [taken, 1.5], [hearing_change, 2], [lost, 0.7],
]
const told_as = new Map<Happens, string>([
  [deaf, 'measures nought'], [put_away, 'is put away'], [taken, 'has its microphone taken'],
  [hearing_change, 'hears otherwise'], [lost, 'loses its microphone'],
])

async function talks_long(world: World, prng: Prng, page: Page): Promise<void> {
  const { device } = page
  if (!device.secure) return
  // Whoever talks for long has said that the page may listen.
  device.microphone_allowed = 'granted'
  const favourite = pick(prng, ['the chat', 'the drawing', null] as const)
  for (let left = prng.between(turns.least, turns.most); left > 0; left -= 1) {
    if (page.program.gone || board_of(page) === null) return
    const happens = pick_weighted(prng, world.calm ? happens_calm : happens_else)
    if (happens !== null) {
      world.clock.after(prng.between(0, pick(prng, [300, 3000, 20_000])), page.program,
        () => {
          happens(world, prng, device)
          const { hearing, reads, calls } = device.microphone
          world.note(`${device.name} ${told_as.get(happens)}: ${hearing}, ${reads}, ${calls}`)
        })
    }
    const into: Into | null = favourite !== null && prng.chance(0.7) ? favourite
      : pick(prng, ['the chat', 'the drawing'] as const)
    if (!(await talked(world, prng, page, into))) await press_some(world, prng, page)
    await until(world, () => device.shows(page) || page.program.gone, back_ms_max)
    // Some look at what became of it, or go somewhere else and come back.
    if (prng.chance(0.25)) await press_some(world, prng, page)
    await settled(world, prng.between(0, pick(prng, [200, 3000])))
  }
}

export const long_speech_steps: readonly Step[] = [{
  name: 'somebody talks to a page for long', weight: 1.5, calm: 3,
  run: at_page(talks_long, page_that_hears),
}]
