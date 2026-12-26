// The life of pages: they are opened, reloaded, left, put out of sight, turned, and closed in the
// middle of anything, and their browser may have no room for what they want to keep.

import { pick, pick_weighted } from '../../outside/chance'
import type { Device } from '../../screen/device'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import type { Prng } from '../../prng'
import { Person } from '../../world/person'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import { odd_value } from '../../world/words'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { guest_admitted } from './accounts'
import { devices, loaded, page_open, page_shown, path_some, until } from './pages'
import { pressed_fast } from './fast'
import { press_some } from './hands'
import { visits_spoilt } from './visited'

const guests_max = 3
const show_ms_max = 20_000
// How many reload by the keys that have the browser use nothing it keeps.
const past_kept_chance = 0.2
// Longer than an open page takes to have the device keep the app.
const keep_ms_max = 12_000

const open: Step = {
  name: 'a page is opened on a screen', weight: 1.5,
  run: page_open,
}

const leave: Step = {
  name: 'a page is reloaded, left or closed', weight: 2,
  run: async (world, prng) => {
    const all = devices(world)
    if (all.length === 0) return page_open(world, prng)
    const device = pick(prng, all)
    const tab = device.shown ?? pick(prng, device.tabs)
    const how = pick_weighted(prng, [['reload', 4], ['back', 3], ['forward', 1], ['elsewhere', 3],
      ['close', 2], ['again', 1], ['quit', 0.7]])
    world.note(`${device.name}: ${how}`)
    if (how === 'reload') tab.reload(!device.touch && prng.chance(past_kept_chance))
    else if (how === 'back') tab.move(-1)
    else if (how === 'forward') tab.move(1)
    else if (how === 'elsewhere') tab.open(await path_some(world, prng))
    else if (how === 'close') device.tab_close(tab)
    // The same board a second time on the same device.
    else if (how === 'again') device.tab_open(new URL(tab.entries[tab.at]?.url ?? '/',
      device.browser.origin).pathname)
    else device.browser.restart()
    return null
  },
}

// People open Yink, or load it again, and press what they see before the page is ready for it.
const early: Step = {
  name: 'somebody presses a page that is still coming', weight: 2,
  run: async (world, prng) => {
    const all = devices(world).filter(({ hand }) => !hand)
    if (all.length === 0) return page_open(world, prng)
    const device = pick(prng, all)
    const tab = device.shown ?? pick(prng, device.tabs)
    const was = tab.page
    device.hand = true
    try {
      if (prng.chance(0.3)) tab.reload()
      else tab.open(prng.chance(0.6) ? '/' : await path_some(world, prng))
      await waited(world, () => tab.page !== was && tab.page !== null, show_ms_max)
      const { page } = tab
      if (page !== null && page !== was) await pressed_early(world, prng, page)
    } finally {
      device.hand = false
    }
    return null
  },
}

async function pressed_early(world: World, prng: Prng, page: Page): Promise<void> {
  const count = prng.between(1, 4)
  for (let at = 0; at < count && !page.program.gone; at += 1) {
    await settled(world, prng.between(1, 300))
    if (prng.chance(0.3)) await pressed_fast(world, prng, page)
    else await press_some(world, prng, page)
  }
  await settled(world, 3000)
}

const sight: Step = {
  name: 'a page goes out of sight', weight: 2,
  run: (world, prng) => {
    const all = devices(world)
    if (all.length === 0) return
    const device = pick(prng, all)
    if (device.tabs.length > 1 && prng.chance(0.4)) return device.tab_show(pick(prng, device.tabs))
    const for_ms = prng.between(1, pick(prng, [300, 10_000, 600_000]))
    world.note(`${device.name} is put away for ${for_ms} ms`)
    device.awake_set(false)
    // The system ends first what runs beside pages nobody sees.
    if (prng.chance(0.5)) {
      world.clock.after(prng.below(for_ms), null, () => device.site_worker.stop())
    }
    world.clock.after(for_ms, null, () => device.browser.program.gone || device.used())
  },
}

const turn: Step = {
  name: 'a device is turned', weight: 1,
  run: (world, prng) => {
    const all = devices(world)
    if (all.length === 0) return
    const device = pick(prng, all)
    const { width, height } = device.size
    const drawn = { width: prng.between(400, 1800), height: prng.between(400, 1100) }
    device.size_set(device.touch ? { width: height, height: width } : drawn)
  },
}

const room: Step = {
  name: 'a browser has no room to keep things', weight: 0.7,
  run: (world, prng) => {
    const all = devices(world)
    if (all.length === 0) return
    const device = pick(prng, all)
    const state = pick(prng, ['full', 'full', 'refused'] as const)
    const for_ms = prng.between(100, 120_000)
    // Some browsers never have room, or are told to keep nothing.
    const stays = prng.chance(0.3)
    const long = stays ? 'from now on' : `for ${for_ms} ms`
    world.note(`${device.name} keeps nothing (${state}) ${long}`)
    storage_state(device, state)
    if (!stays) world.clock.after(for_ms, null, () => storage_state(device, 'open'))
  },
}

// What a page kept in its browser and is nobody's words may be gone, or cut short, or be such as
// another release wrote it. No page falls over it, and what is done afterwards counts as always.
const spoilt: Step = {
  name: 'something a browser kept is not as it was left', weight: 0.6,
  run: (world, prng) => {
    const all = devices(world)
    if (all.length === 0) return
    const device = pick(prng, all)
    if (device.site_worker.active && prng.chance(0.4)) {
      world.note(`${device.name}: the browser drops what is kept of the app`)
      return device.site_worker.dropped()
    }
    const { values } = device.local
    if (prng.chance(0.4)) {
      part_spoilt(world, prng, device)
      // It is read as a page begins.
      if (prng.chance(0.6)) device.shown?.reload()
      return
    }
    const names = [...values].filter(([, text]) =>
      world.marks.in(text).every(({ kind }) => kind.endsWith(' name'))).map(([name]) => name)
    if (names.length === 0) return
    const name = pick(prng, names)
    const text = values.get(name)!
    const next = pick<() => string | null>(prng, [
      () => null, () => text.slice(0, prng.below(text.length + 1)),
      () => JSON.stringify(odd_value(prng)),
      () => text.replace(/\d+/g, (one) =>
        prng.chance(0.5) ? one : String(pick(prng, [0, -1, 2 ** 53 - 1, 2 ** 60]))),
    ])()
    world.note(`${device.name}: ${name} is ${next === null ? 'gone' : `now ${next.slice(0, 80)}`}`)
    if (next === null) values.delete(name)
    else values.set(name, next)
    visits_spoilt(device)
  },
}

// One part of what is kept is not as this release writes it, beside words that are as they were.
function part_spoilt(world: World, prng: Prng, device: Device): void {
  const { values } = device.local
  type Part = { name: string; whole: unknown; at: Record<string, unknown>; key: string }
  const parts: Part[] = []
  for (const [name, text] of values) {
    const whole = parsed(text)
    const walk = (at: unknown): void => {
      if (typeof at !== 'object' || at === null) return
      for (const [key, one] of Object.entries(at)) {
        if (world.marks.in(JSON.stringify(one) ?? '').length > 0) walk(one)
        else parts.push({ name, whole, at: at as Record<string, unknown>, key })
      }
    }
    walk(whole)
  }
  if (parts.length === 0) return
  const name = pick(prng, [...new Set(parts.map((part) => part.name))])
  const { whole, at, key } = pick(prng, parts.filter((part) => part.name === name))
  if (prng.chance(0.3)) delete at[key]
  else at[key] = odd_value(prng)
  world.note(`${device.name}: in ${name}, ${key} is ${JSON.stringify(at[key])?.slice(0, 80)}`)
  values.set(name, JSON.stringify(whole))
  visits_spoilt(device)
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// Whether anything is kept at all is a setting of the browser, which holds for pages loaded later.
export function storage_state(device: Device, state: 'open' | 'full' | 'refused'): void {
  const loads = (device.local.state === 'refused') !== (state === 'refused')
  device.local.state = state
  for (const { session } of device.tabs) session.state = state
  if (loads) for (const tab of device.tabs) tab.reload()
}

// The device knows it has no network, and says so to its pages. Gives what ends it sooner.
function offline_for(world: World, device: Device, for_ms: number): () => void {
  const { host } = device.browser.computer
  world.note(`${device.name} is offline for ${for_ms} ms`)
  device.online_set(false)
  if (device.browser.computer !== world.mac) world.network.reach_set(host, 'down')
  let over = false
  const back = () => {
    if (over) return
    over = true
    if (!device.asleep) world.network.reach_set(host, 'up')
    device.online_set(true)
  }
  world.clock.after(for_ms, null, back)
  return back
}

const offline: Step = {
  name: 'a device is offline', weight: 1.5,
  run: (world, prng) => {
    const all = devices(world)
    if (all.length === 0) return
    offline_for(world, pick(prng, all),
      prng.between(1, pick(prng, [500, 20_000, 300_000])))
  },
}

// A device keeps the app, once it was open there for a while with nothing in its way.
async function kept_by_now(world: World, { device, tab }: Page): Promise<boolean> {
  const { person, origin } = device.browser
  const as_ever = () => world.calm && person.kind === 'you' && device.local.state === 'open' &&
    origin.startsWith('https:') && tab.page?.started === true && tab.page.connected().size > 0
  for (let at = 0; at < 4; at += 1) {
    if (!as_ever()) return false
    await settled(world, keep_ms_max / 4)
  }
  return as_ever()
}

// On a journey without a network somebody opens what they had open before.
const opened_offline: Step = {
  name: 'the app is opened without a network', weight: 1, calm: true,
  run: async (world, prng) => {
    const all = devices(world).filter(({ browser }) => browser.computer !== world.mac)
    if (all.length === 0) return
    const device = pick(prng, all)
    const tab = device.shown ?? pick(prng, device.tabs)
    const page = page_shown(device)
    if (page === null || device.hand) return
    const kept = await kept_by_now(world, page)
    const { pathname } = new URL(page.entry.url)
    const back = offline_for(world, device, prng.between(show_ms_max, 3 * show_ms_max))
    if (prng.chance(0.5)) tab.reload()
    else tab.open(prng.chance(0.5) ? '/' : pathname)
    const there = () => !tab.loading && tab.page?.started === true
    const shown = await until(world, there, show_ms_max)
    // What comes next in a quiet time is to find nothing wrong.
    if (world.calm) back()
    if (shown || !kept) return
    world.finding('what was saved stays saved', 'not there without a network',
      'The app was open on a device, and does not open there once it has no network.',
      `${device.name}, ${page.entry.url}\n${tab.unloaded ?? tab.page?.said.at(-1)?.words ?? ''}`)
  },
}

// A guest scans the code shown on a board, and is before the page a guest sees first.
async function guest_page(world: World, prng: Prng): Promise<{ page: Page; board: string } | null> {
  const host = yours(world, prng)
  const { sessions } = await boards_list(host)
  if (sessions.length === 0) return null
  const { id } = pick(prng, sessions)
  const invited = await host.ask(`/api/multiplayer/invite?session=${id}`, { json: {} })
  const code = invited.json?.code as string | undefined
  if (code === undefined) return null
  const person = new Person(`guest${world.browsers.length}`, 'guest')
  const browser = world.device(person, 'phone', person.name)
  world.secret(code, 'guest link', person)
  person.links.add(id)
  const tab = screens_of(world).device(browser).tab_open(`/s/${id}?guest=${code}`)
  const page = await loaded(world, tab)
  world.note(`${person.name} opens a link to ${id}`)
  return page === null ? null : { page, board: id }
}

const guest: Step = {
  name: 'a guest opens their link on a page', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const guests = world.browsers.filter(({ person }) => person.kind === 'guest')
    if (guests.length >= guests_max || world.calm && devices(world).length === 0) return
    const opened = await guest_page(world, prng)
    if (opened === null) return
    const { page, board } = opened
    const { person } = page.device.browser
    const hand = new Hand(world, page)
    await until(world, () => hand.writables().length > 0, show_ms_max)
    const field = hand.writables()[0]
    if (field === undefined) return guest_fails(world, page, 'may write no name')
    await hand.press(field, 'touch')
    const mark = world.mark('person name', person, board)
    await new Keys(hand).write(world.words(prng, mark, 24, 0.1), 'keys', 20)
    if (!world.calm && prng.chance(0.3)) return press_some(world, prng, page)
    await new Keys(hand).key('Enter')
    await settled(world, world.calm ? 1500 : prng.between(0, 3000))
    if (!world.calm && prng.chance(0.4)) return
    const knocks = await guest_admit(world, prng, board)
    void guest_known(world, page)
    if (!world.calm || knocks === 0) return
    if (!(await until(world, () => page.program.gone || hand.canvas() !== null, show_ms_max))) {
      guest_fails(world, page, 'was let in and sees no board')
    }
  },
}

// The number Yink gave a guest, once they are in: by it they are sent away.
async function guest_known(world: World, { device: { browser } }: Page): Promise<void> {
  await settled(world, 3000)
  const { json } = await browser.ask('/api/multiplayer/me')
  const id = (json?.guest as { id?: string } | undefined)?.id
  if (id !== undefined) world.guest_ids.set(browser, id)
}

function guest_fails(world: World, page: Page, what: string): void {
  if (!world.calm || page.program.gone) return
  world.finding('the rest keeps working', `a guest ${what}`,
    `A guest who opened a link ${what}.`,
    (page.window.document.body.textContent ?? '').replace(/\s+/g, ' ').slice(-1500))
}

// The person sees who knocks, and lets them in: how many.
async function guest_admit(world: World, prng: Prng, board: string): Promise<number> {
  const host = yours(world, prng)
  const look = async () => {
    const { json } = await host.ask(`/api/multiplayer/chat?session=${board}`)
    return (json?.knocks ?? []) as { id: string }[]
  }
  let knocks = await look()
  // In a calm time they wait until somebody does.
  for (let left = 10; left > 0 && world.calm && knocks.length === 0; left -= 1) {
    await settled(world, 1000)
    knocks = await look()
  }
  for (const { id } of knocks) {
    const told = guest_admitted(world, board)
    const answer = await host.ask(`/api/multiplayer/admit?session=${board}`,
      { json: { knock_id: id } })
    world.note(`a knock at ${board} is answered: ${answer.status}`)
    told(answer.status)
  }
  return knocks.length
}

export const life_steps: readonly Step[] = [
  open, leave, early, sight, turn, room, spoilt, offline, opened_offline, guest,
]
