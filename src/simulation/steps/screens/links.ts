// A link leads where it says, whether it is opened in its own page or in a tab beside it, which
// leaves the first page as it was. The way back brings back what was there before.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import type { World } from '../../world/world'
import { answer_ms_max, differs, rest, text_now, Try, unmarked } from './conventions'
import { loaded, until } from './pages'

// Whether a page is at the place an address names. It may say in other words what it shows of it.
function is_at(url: string | undefined, to: string): boolean {
  if (url === undefined) return false
  const [is, wanted] = [new URL(url), new URL(to)]
  const plain = ({ origin, pathname }: URL) => `${origin}${pathname.replace(/\/$/, '')}`
  const said = [...wanted.searchParams.values()].map(encodeURIComponent)
  return plain(is) === plain(wanted) && said.every((value) => is.search.includes(value))
}
const same_place = (one: string, other: string) => is_at(one, other) && is_at(other, one)

// What Home says that waits for the person: whoever goes to a board has seen what waited there.
const waits_for = ({ window }: Page): string => (window.document as unknown as Document)
  .querySelector('[aria-label="Waiting for you"]')?.textContent ?? ''

// Those within Yink, to another place than the page is at.
function links_of(page: Page, hand: Hand): HTMLAnchorElement[] {
  const all = hand.pressables().filter((one) => one.matches('a[href]:not([download])') &&
    one.closest('.tl-canvas') === null) as HTMLAnchorElement[]
  return all.filter((one) => {
    const { href, origin } = new URL(one.getAttribute('href')!, page.entry.url)
    return origin === page.device.browser.origin && !same_place(href, page.entry.url)
  })
}

export async function link_check(world: World, prng: Prng, page: Page): Promise<void> {
  const hand = new Hand(world, page)
  const all = links_of(page, hand)
  if (all.length === 0) return
  const link = pick(prng, all)
  const to = new URL(link.getAttribute('href')!, page.entry.url).href
  const { device } = page
  if (!device.touch && prng.chance(0.5)) return opened_apart(world, page, hand, link, to)
  const it = new Try(world, page, link, 'press')
  const before = await rest(world, page)
  if (it.gone || !it.there) return
  const waited = waits_for(page)
  const from = page.entry.url
  world.note(`${device.name}, page ${page.number}: follows ${it.label} to ${to}`)
  await it.press(link)
  const { tab } = page
  const at = () => tab.page?.entry.url
  if (!(await until(world, () => is_at(at(), to), answer_ms_max))) {
    return it.find('leads elsewhere', `${it.label} leads elsewhere than it says.`,
      `says: ${to}\nis at: ${at() ?? tab.unloaded}`)
  }
  await rest(world, tab.page ?? page)
  tab.move(-1)
  if (!(await until(world, () => at() !== undefined && same_place(at()!, from), answer_ms_max))) {
    return it.find('no way back', `After ${it.label} the way back does not lead back.`,
      `from: ${from}\nis at: ${at() ?? tab.unloaded}`)
  }
  // One that was loaded anew is another page, and nothing of it lived on.
  if (it.gone || tab.page !== page) return
  await until(world, () => it.gone || text_now(page) === before, answer_ms_max)
  if (!it.gone && waits_for(page) !== waited) return
  it.by = 'going back'
  if (!it.gone && text_now(page) !== before) await differs(it, before, text_now(page))
}

// With the key for it held, as people do who want both.
async function opened_apart(
  world: World, page: Page, hand: Hand, link: HTMLAnchorElement, to: string,
): Promise<void> {
  const { device, tab, number } = page
  const label = unmarked(link)
  const from = page.entry.url
  const had = new Set(device.tabs)
  world.note(`${device.name}, page ${number}: opens ${label} in a tab of its own`)
  hand.held = { metaKey: true }
  await hand.press(link, 'mouse')
  hand.held = {}
  const other = () => device.tabs.find((one) => !had.has(one)) ?? null
  const find = (rule: string, words: string, detail: string): void => {
    world.finding('a page does what it says', `${rule}: ${label}`, words,
      `${detail}\n${device.name}, page ${number}, ${from}`)
  }
  if (!(await until(world, () => page.program.gone || other() !== null, answer_ms_max))) {
    return find('opens no tab', `${label} does not open in a tab of its own.`, `leads to ${to}`)
  }
  const beside = other()
  if (beside === null) return
  const opened = await loaded(world, beside)
  if (opened !== null && !is_at(opened.entry.url, to)) {
    find('leads elsewhere in a tab', `${label} leads elsewhere in a tab of its own.`,
      `says: ${to}\nis at: ${opened.entry.url}`)
  }
  device.tab_close(beside)
  device.tab_show(tab)
  if (page.program.gone || page.entry.url === from) return
  find('goes along with a tab', `${label}, opened in a tab of its own, takes its page along.`,
    `was at: ${from}\nis at: ${page.entry.url}`)
}
