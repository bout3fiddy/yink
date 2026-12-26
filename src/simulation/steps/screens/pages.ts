// The pages people have open in a run, and how a step comes by one.

import { pick, pick_weighted } from '../../outside/chance'
import type { Device } from '../../screen/device'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import type { Tab } from '../../screen/tab'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import { board_some } from '../agents/life'
import { boards_list } from '../boards'

const pages_max = 3
const look_ms = 50
const load_ms_max = 20_000
const again_ms = 30_000

// Waits until something holds, looking less often than what waits for the board alone.
export function until(world: World, held: () => boolean, most_ms: number): Promise<boolean> {
  const until_ms = world.clock.elapsed_ms() + most_ms
  return new Promise((done) => {
    const look = () => {
      if (held()) return done(true)
      if (world.clock.elapsed_ms() >= until_ms) return done(false)
      return void world.clock.after(look_ms, null, look)
    }
    look()
  })
}

// Devices with a tab, without those whose browser ended with its pages.
export function devices(world: World): Device[] {
  const all = [...screens_of(world).devices.values()]
  for (const device of all) {
    for (const tab of [...device.tabs]) {
      if (tab.page !== null && tab.page.program.gone && !tab.loading) device.tab_drop(tab)
    }
  }
  return all.filter(({ tabs, asleep, browser }) =>
    tabs.length > 0 && !asleep && !browser.program.gone)
}

export function page_shown(device: Device): Page | null {
  const { shown } = device
  const page = shown?.page ?? null
  if (shown === null || page === null || page.program.gone) return null
  if (!page.unstarted) return page
  // As anybody does with a page that does not come, though not without a pause.
  const since_ms = device.world.clock.elapsed_ms() - shown.loaded_ms
  if (!shown.loading && since_ms >= again_ms) shown.reload()
  return null
}

export const board_of = (page: Page): string | null =>
  /^\/s\/([^/?#]+)/.exec(new URL(page.entry.url).pathname)?.[1] ?? null

// Where a person may go: Home, which Yink's picture among the apps of a device opens, or a board
// they have the address of, most often one that agents are on.
export async function path_some(world: World, prng: Prng): Promise<string> {
  const { sessions } = await boards_list(world.stage)
  if (sessions.length === 0 || prng.chance(0.3)) return '/'
  const board = prng.chance(0.7) ? await board_some(world, prng, world.stage) : null
  return `/s/${board ?? pick(prng, sessions).id}`
}

// Whose browser may be used: mostly the person's own, now and then a guest's or a stranger's.
function browser_some(world: World, prng: Prng): Browser {
  const all = world.browsers.filter(({ site, origin, computer }) => site === origin &&
    !(computer.asleep_until_ms > world.clock.elapsed_ms()))
  if (all.length === 0) return world.stage
  return pick_weighted(prng, all.map((one) => {
    const { person: { kind }, computer } = one
    // Most is drawn and said on a tablet or a phone, and not at the computer itself.
    const own = computer === world.mac ? 4 : 8
    return [one, kind === 'you' ? own : kind === 'guest' ? 4 : 1] as const
  }))
}

async function page_wanted(
  world: World, prng: Prng, wanted: (page: Page) => boolean, path: () => Promise<string>,
  on: (device: Device) => boolean,
): Promise<Page | null> {
  const right = (page: Page | null): page is Page => page !== null && !page.program.gone &&
    page.connected().size > 0 && wanted(page)
  const own = devices(world).filter((device) => device.browser.person.kind === 'you' &&
    !device.hand && on(device))
  const all = own.map(page_shown).filter(right)
  if (all.length > 0) return pick(prng, all)
  if (own.length === 0) return null
  const tab = pick(prng, own).tabs[0]!
  tab.device.tab_show(tab)
  tab.open(await path())
  const page = await loaded(world, tab)
  await until(world, () => right(page), load_ms_max)
  return right(page) ? page : null
}

// One of the person's own pages, in step with its computer, for a calm moment. Where theirs show
// nothing of the kind, one of them is taken there. A run without pages stays without.
export async function page_calm(
  world: World, prng: Prng, wanted: (page: Page) => boolean, path: () => Promise<string>,
  on = (_: Device) => true,
): Promise<Page | null> {
  const page = await page_wanted(world, prng, wanted, path, on)
  // They take it up, and its screen is on: a page that nobody sees is not kept up to date.
  page?.device.used()
  // A hand at a page changes the drawing without telling the run what it drew.
  const board = page === null ? null : board_of(page)
  if (board !== null) world.boards_paged.add(board)
  return page
}

export async function loaded(world: World, tab: Tab): Promise<Page | null> {
  await until(world, () => !tab.loading, load_ms_max)
  return tab.page
}

export async function page_open(world: World, prng: Prng): Promise<Page | null> {
  const path = await path_some(world, prng)
  const there = devices(world)
  const open = there.reduce((sum, { tabs }) => sum + tabs.length, 0)
  if (open >= pages_max) {
    const device = pick(prng, there)
    const tab = pick(prng, device.tabs)
    device.tab_show(tab)
    tab.open(path)
    return loaded(world, tab)
  }
  const browser = browser_some(world, prng)
  if (browser.program.gone) browser.restart()
  const { size } = screens_of(world).devices
  world.note(`${browser.person.name} opens ${path} on ${browser.computer.host.name} (${size})`)
  return loaded(world, screens_of(world).device(browser).tab_open(path))
}

// The page a person has before them, or one they open. Null when nothing can be opened now.
export async function page_some(world: World, prng: Prng): Promise<Page | null> {
  const pages = devices(world).map(page_shown).filter((page) => page !== null)
  if (pages.length > 0) return pick(prng, pages)
  // Calm steps are taken in runs without pages too, which stay without.
  if (world.calm && devices(world).length === 0) return null
  const page = await page_open(world, prng)
  await settled(world, world.calm ? 3000 : prng.between(10, 3000))
  return page === null || page.program.gone ? null : page
}
