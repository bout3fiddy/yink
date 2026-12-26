// What a page asks for by itself while nobody does anything, beside one opened anew at the same
// place. Once a sheet is closed or a place is left, nothing asks for what was shown there.

import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import { fresh_open, still } from './fresh'
import { opened_of } from './in_peace'
import { until } from './pages'
import { has_chat, shown_read } from './shown'

const quiet_ms = 60_000
const loads_ms_max = 12_000
// Once may be the end of something. What is asked for again goes on.
const goes_on = 2

// Of what an address names, only that is kept which is a thing and no version of it.
const things = ['session', 'board', 'take', 'id', 'agent']

type Asks = Map<string, number>
function asks_watched(page: Page): Asks {
  const asks: Asks = new Map()
  page.on_ask = (method, { pathname, searchParams }) => {
    const of = things.flatMap((name) => searchParams.has(name)
      ? [`${name}=${searchParams.get(name)}`] : [])
    const address = `${method} ${pathname}${of.length === 0 ? '' : `?${of.join('&')}`}`
    asks.set(address, (asks.get(address) ?? 0) + 1)
  }
  return asks
}

// The large parts of a page that are drawn, and what is unfolded in them.
const parts = 'nav,aside,main,section,form,[role="tabpanel"],[role="region"]'
function parts_read(world: World, page: Page): string[] {
  const hand = new Hand(world, page)
  const look = hand.look()
  const drawn = [...hand.document.querySelectorAll(`${parts},[aria-expanded="true"]`)]
    .filter((one) => look.drawn(one))
  return drawn.map((one) => `${one.tagName}.${one.getAttribute('class')} ${
    one.getAttribute('aria-expanded') ?? ''}`)
}

// The older page shows no part that the other does not, and its chat is with the same board.
function alike(world: World, one: Page, other: Page): boolean {
  if (one.entry.url !== other.entry.url || opened_of(one).length > 0) return false
  const more = parts_read(world, other)
  for (const part of parts_read(world, one)) {
    const at = more.indexOf(part)
    if (at < 0) return false
    more.splice(at, 1)
  }
  const [was, is] = [shown_read(one), shown_read(other)]
  return was.chat_with === is.chat_with && (!has_chat(was.root) || has_chat(is.root))
}

// What only the older page goes on asking for. Null when the two cannot be compared.
export async function asks_beside(world: World, page: Page): Promise<string[] | null> {
  const fresh = await fresh_open(world, page)
  try {
    const other = fresh.shown?.page ?? null
    if (other === null) return null
    const gone = () => page.program.gone || page.closed || other.program.gone
    await until(world, () => gone() || other.connected().size > 0, loads_ms_max)
    await still(world, other)
    if (gone() || !alike(world, page, other)) return null
    const [asks, usual] = [asks_watched(page), asks_watched(other)]
    await settled(world, quiet_ms)
    if (gone() || !alike(world, page, other)) return null
    return [...asks].filter(([address, count]) => count >= goes_on && !usual.has(address))
      .map(([address, count]) => `${address}, ${count} times`)
  } finally {
    page.on_ask = null
    fresh.browser.program.finish({ code: 0, signal: null, error: null })
  }
}
