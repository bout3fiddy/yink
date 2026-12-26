// The parts of Yink's page a person goes to and stays at for a while. Each has the way there, which
// is what they press one after another, and what it stands in. Every part is a step of its own, so
// that a run which likes one goes there again and again. What is done there is left to chance.

import { pick, pick_weighted } from '../../outside/chance'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { at_page, keys_some, pointer_some, press_some, write_some } from './hands'
import { board_of, path_some } from './pages'
import { files_picked } from './picked'

export type Place = {
  readonly name: string
  readonly weight: number
  readonly on: 'home' | 'board'
  // What is pressed to come there, by what the page calls it. One that is not shown is passed over,
  // and one after a `!` is held.
  readonly way: readonly string[]
  readonly part: string
}

const tab = (at: string) => `.todo__tabs .todo__tab${at}`
export const places: readonly Place[] = [
  { name: 'the chat', weight: 5, on: 'board', way: ['.chat-toggle button'], part: '.chat' },
  { name: 'what a message brings along', weight: 1.5, on: 'board',
    way: ['.chat-toggle button', '.chat__attach button,button[aria-label="Add attachment"]'],
    part: '.chat' },
  { name: 'an agent of the chat', weight: 1.5, on: 'board',
    way: ['.chat-toggle button', '.chat__agent'], part: '.chat' },
  { name: 'the sheet of an agent', weight: 1.5, on: 'board',
    way: ['.chat-toggle button', '!.chat__head .chat__switch'], part: '.chat' },
  { name: 'how hard an agent thinks', weight: 0.7, on: 'board',
    way: ['.chat-toggle button', '!.chat__head .chat__switch'], part: '.thinking' },
  { name: 'a picture cut from the drawing', weight: 1, on: 'board',
    way: ['.chat-toggle button', '.chat__attach button,button[aria-label="Add attachment"]',
      '.attachment__menu button:nth-child(2)'], part: '.crop' },
  { name: 'what an agent pinned to a drawing', weight: 1, on: 'board',
    way: ['.agent-marks__marker'], part: '.agent-marks' },
  { name: 'the views of a drawing', weight: 2, on: 'board', way: ['.views__button'],
    part: '.views' },
  { name: 'the pages and files of a board', weight: 1.5, on: 'board',
    way: ['.pages-pill__button', '.pages__switch-tab'], part: '.pages-pill,.pages' },
  { name: 'the way to another board', weight: 1, on: 'board', way: ['.title__jump'],
    part: '[role="dialog"]' },
  { name: 'the lines of Home', weight: 1.5, on: 'home', way: [tab(':first-child')],
    part: '.home__view' },
  { name: 'the to-dos', weight: 2, on: 'home', way: [tab(':nth-child(2)')], part: '.home__view' },
  { name: 'the workflows', weight: 2, on: 'home', way: [tab(':last-child'), '.workflows__open'],
    part: '.workflows,.workflow-sheet' },
  { name: 'the days and times of a workflow', weight: 1.5, on: 'home',
    way: [tab(':last-child'), '.workflows__open', '.workflow-sheet__rows button:first-child',
      '.workflow-when__choice[aria-checked="false"]', '.workflow-when__word'],
    part: '.workflow-when' },
]

// By a link of the page when it has one, or by an address they know.
async function gone_to(world: World, prng: Prng, page: Page, on: Place['on']): Promise<boolean> {
  const there = () => (board_of(page) === null ? 'home' : 'board') === on
  if (there()) return true
  const hand = new Hand(world, page)
  const links = hand.pressables().filter((one) => {
    const to = one.getAttribute('href')
    return on === 'home' ? to === '/' : to?.startsWith('/s/')
  })
  if (links.length > 0) await hand.press(pick(prng, links), pointer_some(page, prng))
  else {
    const path = on === 'home' ? '/' : await path_some(world, prng)
    const { shown } = page.device
    if (path === '/' && on === 'board' || shown?.page !== page) return false
    shown.open(path)
  }
  await settled(world, 1500)
  return !page.program.gone && there()
}

async function stays(world: World, prng: Prng, page: Page, part: string): Promise<void> {
  const count = world.calm ? 1 : prng.between(3, 14)
  for (let at = 0; at < count && !page.program.gone; at += 1) {
    const what = pick_weighted(prng, [['press', 7], ['write', 2], ['keys', 1], ['wait', 1]])
    if (what === 'press') await press_some(world, prng, page, part)
    else if (what === 'write') await write_some(world, prng, page, part)
    else if (what === 'keys') await keys_some(world, prng, page)
    await files_picked(world, prng, page)
    await settled(world, prng.between(50, pick(prng, [500, 3000, what === 'wait' ? 60_000 : 800])))
  }
}

async function visits(world: World, prng: Prng, page: Page, place: Place): Promise<void> {
  if (!(await gone_to(world, prng, page, place.on))) return
  const hand = new Hand(world, page)
  for (const said of place.way) {
    const held = said.startsWith('!')
    const one = held ? said.slice(1) : said
    if (page.program.gone) return
    // The chat may stand open already, and its button would put it away.
    if (one.startsWith('.chat-toggle') && hand.document.querySelector('.chat') !== null) continue
    const all = hand.pressables().filter((button) => button.matches(one))
    if (all.length === 0) continue
    world.note(`${page.device.name}, page ${page.number}: goes to ${place.name} by ${one}`)
    await hand.press(pick(prng, all), pointer_some(page, prng), held ? 1200 : 60)
    await settled(world, 800)
    await files_picked(world, prng, page)
  }
  if (!page.program.gone) await stays(world, prng, page, place.part)
}

export const place_steps: readonly Step[] = places.map((place) => ({
  name: `somebody is at ${place.name}`, weight: place.weight, calm: true,
  run: at_page((world, prng, page) => visits(world, prng, page, place)),
}))
