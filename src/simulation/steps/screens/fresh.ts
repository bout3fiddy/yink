import { Device } from '../../screen/device'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import { Browser } from '../../world/browser'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import { loaded } from './pages'
import { shown_read } from './shown'

const still_ms = 1500
export const still_ms_max = 30_000

export async function still(world: World, page: Page): Promise<void> {
  const until_ms = world.clock.elapsed_ms() + still_ms_max
  let last = ''
  while (world.clock.elapsed_ms() < until_ms && !page.program.gone) {
    const now = shown_read(page).text
    if (now === last && now.length > 2) return
    last = now
    await settled(world, still_ms)
  }
}

export type Place = {
  readonly path: string
  readonly storage: ReadonlyMap<string, string>
}
export function place_of(page: Page): Place {
  const { pathname, search } = new URL(page.entry.url)
  return { path: pathname + search, storage: new Map(page.device.browser.storage) }
}

export async function fresh_open(
  world: World, page: Page, place = place_of(page),
): Promise<Device> {
  const { browser, size } = page.device
  const { person, computer, kind, origin } = browser
  const twin = new Browser(person, computer, kind, origin)
  world.person_is(twin.program, person)
  for (const [name, value] of browser.cookies) twin.cookies.set(name, value)
  for (const [name, value] of place.storage) twin.storage.set(name, value)
  const device = new Device(screens_of(world), twin)
  device.size = size
  for (const [name, kept] of page.device.databases) device.databases.set(name, kept)
  device.site_worker.as_of(page.device.site_worker)
  const tab = device.tab_open(place.path)
  await loaded(world, tab)
  return device
}
