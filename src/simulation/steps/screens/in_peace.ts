import type { Page } from '../../screen/page'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import { fresh_open, still, type Place } from './fresh'
import { until } from './pages'
import { differences, has_chat, marks_out, shown_read, type Shown } from './shown'

const between_ms = 1200
const seen_ms_max = 12_000

export type There = { readonly page: Page; readonly gone: boolean; follow(): Promise<boolean> }

export type Trail<Who extends There> = {
  readonly place: Place
  readonly done: ((there: Who) => Promise<boolean>)[]
}

const opened = '[role="dialog"],dialog[open],[role="menu"],[role="listbox"]'
export const name_of = (one: Element): string => {
  const by = one.getAttribute('aria-labelledby')
  const said = by === null ? null : one.ownerDocument.getElementById(by)?.textContent
  return marks_out(`${one.getAttribute('role') ?? 'dialog'} ${
    said ?? one.getAttribute('aria-label') ?? ''}`)
}
export const opened_of = ({ window }: Page): Element[] =>
  [...(window.document as unknown as Document).querySelectorAll(opened)]
const opened_read = (page: Page): string => opened_of(page).map(name_of).sort().join(', ')
export const stays_open = (page: Page, one: Element, name: string): boolean =>
  one.isConnected || opened_of(page).some((each) => name_of(each) === name)

const place_read = ({ root, chat_with, turned_to }: Shown) =>
  `chat with ${has_chat(root) ? chat_with : 'nobody'}, turned to ${turned_to}`

function apart(one: Page, other: Page): string | null {
  const [here, there] = [opened_read(one), opened_read(other)]
  if (here !== there) return `what is open\nit shows:  ${here}\nin peace:  ${there}`
  const [was, is] = [shown_read(one), shown_read(other)]
  if (place_read(was) !== place_read(is)) {
    return `where it is\nit shows:  ${place_read(was)}\nin peace:  ${place_read(is)}`
  }
  const [found] = differences(was, is)
  return found === undefined ? null : `${found.where}\nit shows:  ${found.was.slice(0, 500)}\n` +
    `in peace:  ${found.is.slice(0, 500)}`
}

export async function unlike_in_peace<Who extends There>(
  world: World, it: There, { place, done }: Trail<Who>, at: (page: Page) => Who,
): Promise<string | null | undefined> {
  const fresh = await fresh_open(world, it.page, place)
  fresh.hand = true
  try {
    const page = fresh.shown?.page ?? null
    if (page === null) return
    const there = at(page)
    await until(world, () => there.gone || page.connected().size > 0, seen_ms_max)
    for (const one of done) {
      await settled(world, between_ms)
      if (!(await there.follow()) || !(await one(there))) {
        world.note('the same cannot be done on a page opened anew')
        return
      }
    }
    if (!(await there.follow())) return
    await still(world, there.page)
    let found: string | null = null
    await until(world, () => {
      found = it.gone || there.gone ? null : apart(it.page, there.page)
      return found === null
    }, seen_ms_max)
    world.note(`the same is done in peace, ${done.length} things`)
    return found
  } finally {
    fresh.browser.program.finish({ code: 0, signal: null, error: null })
  }
}
