// Devices paired and removed, and guests: let in by a link and an Admit, talking, sent away.

import { header_board_stage } from '../../shared/whiteboard'
import { pick, prng_named } from '../outside/chance'
import type { Sent } from '../outside/network'
import type { Browser } from '../world/browser'
import type { Prng } from '../prng'
import type { Effect, Json } from '../world/effects'
import { Person } from '../world/person'
import { settled, type Kit } from '../world/run'
import type { Step } from '../world/step'
import { json_of, type World } from '../world/world'
import { boards_list, clean, yours } from './boards'

const devices_max = 5
// How often it is looked whether the board has its address on the internet.
const linked_looks = 20
// Those let in now, and all who ever came.
const guests_max = 4
const guests_ever_max = 12

// As the person does it: the code on the computer's screen is scanned with the device.
export async function device_pair(world: World, browser: Browser, home = false): Promise<boolean> {
  const board = (await boards_list(world.stage)).sessions[0]?.id ?? 'default'
  const headers = { [header_board_stage]: 'browser-qr' }
  const asked_ms = world.clock.elapsed_ms()
  const shown = await world.stage.ask(`/api/pairing?session=${board}`, { headers })
  world.works('show a code to pair a device with', shown)
  const { url, local } = (shown.json ?? {}) as { url?: string; local?: { url: string } }
  if (url === undefined || !url.includes('device=')) return false
  // Either of two codes: one that leads there from anywhere, and one for at home.
  return device_opens(world, browser, local !== undefined && home ? local.url : url, asked_ms)
}

// An address with a code in it, asked for at a moment, is opened on the device.
export async function device_opens(
  world: World, browser: Browser, url: string, asked_ms: number,
): Promise<boolean> {
  const at = new URL(url)
  const code = at.searchParams.get('device')!
  world.secret(code, 'pairing code', browser.person)
  world.codes_shown.set(code, { at_ms: world.clock.elapsed_ms(), server: world.server })
  const right = browser.person.kind === 'you' ? null : browser.person.allow('all', asked_ms)
  browser.origin = at.origin
  const opened = await browser.open(at.pathname + at.search)
  world.note(`${browser.computer.host.name} is paired: ${opened.status}`)
  world.works('pair a device', opened)
  if (opened.ok) {
    for (const [, value] of browser.cookies) world.secret(value, 'device token', browser.person)
    return true
  }
  if (right !== null) right.until_ms = asked_ms
  return false
}

const device_added: Step = {
  name: 'a device is paired', weight: 1.5, calm: true, makes: true,
  run: (world, prng) => device_comes(world, prng, (browser) =>
    device_pair(world, browser, prng.chance(0.2))),
}

// One more device of the person's, paired in the way given.
export async function device_comes(
  world: World, prng: Prng, pair: (browser: Browser) => Promise<boolean>,
): Promise<void> {
  const own = world.browsers.filter(({ person }) => person === world.you)
  if (own.length >= devices_max) return
  const kind = pick(prng, ['ipad', 'phone'] as const)
  const browser = world.device(world.you, kind, `${kind}${world.browsers.length}`)
  // It may use its mobile network, though it is at home.
  if (!world.calm && prng.chance(0.2)) world.roads?.carry(browser, 'mobile')
  if (!(await pair(browser))) return
  // At once: another may take every device's right away before it has asked for its number.
  world.paired.add(browser)
  browser.device_id = await id_given(browser)
}

// The number Yink gave it, as it is told itself.
async function id_given(browser: Browser): Promise<string | null> {
  const { json } = await browser.ask('/api/devices')
  const listed = (json?.devices ?? []) as { id: string; this: boolean }[]
  return listed.find((one) => one.this)?.id ?? null
}

// Most people have paired a phone or a tablet long before, by the address their board has wherever
// they are, where it has one.
async function devices_at_first(world: World): Promise<void> {
  const prng = prng_named(world.seed, 'devices at first')
  const linked = async () =>
    typeof (await world.stage.ask('/api/settings')).json?.link === 'string'
  for (let left = linked_looks; world.roads !== null && left > 0; left -= 1) {
    if (await linked()) break
    await settled(world, 500)
  }
  for (let left = pick(prng, [0, 1, 1, 2, 2]); left > 0; left -= 1) {
    await device_added.run(world, prng)
  }
}

// A device given away: it was the person's, and what it is shown from now on is a stranger's.
const device_removed: Step = {
  name: 'a device is removed', weight: 0.7,
  run: async (world, prng) => {
    const there = [...world.paired]
    if (there.length < 2) return
    const gone = pick(prng, there)
    gone.device_id ??= await id_given(gone)
    if (gone.device_id === null) return
    // The page on the computer’s own screen cannot do it.
    const by = pick(prng, [gone, ...there])
    const answer = await by.ask('/api/devices/forget-one', { json: { id: gone.device_id } })
    world.note(`${gone.computer.host.name} is removed: ${answer.status}`)
    if (!answer.ok && answer.status !== 0) return
    device_given_away(world, gone, answer.ok)
  },
}

// Whoever has it from now on is a stranger. Without an answer nobody knows whether it was removed,
// and then its right stays open.
export function device_given_away(world: World, gone: Browser, sure: boolean): void {
  world.paired.delete(gone)
  const person = new Person(`${gone.computer.host.name}, removed`, 'removed')
  const right = person.allow('all', 0)
  if (sure) right.until_ms = world.clock.elapsed_ms()
  gone.person = person
}

const device_visits: Step = {
  name: 'a page is opened', weight: 3, calm: true,
  run: async (world, prng) => {
    const browser = pick(prng, world.browsers.filter(({ site, origin }) => site === origin))
    const { sessions } = await boards_list(world.stage)
    const board = sessions.length > 0 && prng.chance(0.7) ? `/s/${pick(prng, sessions).id}` : '/'
    if (prng.chance(0.2) && !browser.program.gone) browser.restart()
    const answer = await browser.open(board)
    world.note(`${browser.computer.host.name} opens ${board}: ${answer.status}`)
    if (browser === world.stage || world.paired.has(browser)) world.works('open a page', answer)
  },
}

// The guests who are let in to a board at this moment.
export function guests_in(world: World): Browser[] {
  const now_ms = world.clock.elapsed_ms()
  return world.browsers.filter(({ person, program }) => person.kind === 'guest' &&
    !program.gone && person.rights.some(({ board }) => person.allowed(board, now_ms)))
}

export const guest_comes: Step = {
  name: 'a guest comes', weight: 2, calm: true, makes: true,
  run: async (world, prng) => {
    const ever = world.browsers.filter(({ person }) => person.kind === 'guest').length
    if (guests_in(world).length >= guests_max || ever >= guests_ever_max) return
    const host = yours(world, prng)
    const { sessions } = await boards_list(host)
    if (sessions.length === 0) return
    const { id } = pick(prng, sessions)
    const invited = await host.ask(`/api/multiplayer/invite?session=${id}`, { json: {} })
    world.works('make a link for a guest', invited)
    if (!invited.ok) return
    const { code } = invited.json as { code: string }
    const person = new Person(`guest${world.browsers.length}`, 'guest')
    const guest = world.device(person, 'phone', person.name)
    world.secret(code, 'guest link', person)
    person.links.add(id)
    await guest.open(`/s/${id}?guest=${code}`)
    await guest.ask(`/api/multiplayer/invite-info?code=${code}`)
    const mark = world.mark('person name', person, id)
    const name = world.words(prng, mark, 24, 0.1)
    const knocked = await guest.ask('/api/multiplayer/knock', { json: { code, name } })
    const { id: knock, secret } = (knocked.json ?? {}) as { id?: string; secret?: string }
    world.note(`${person.name} knocks at ${id}: ${knocked.status}`)
    world.works('knock with a guest’s link', knocked)
    if (knock === undefined) return
    const asked_ms = world.clock.elapsed_ms()
    const says = prng.chance(0.8) ? 'admit' : 'deny'
    const admitted = await yours(world, prng)
      .ask(`/api/multiplayer/${says}?session=${id}`, { json: { knock_id: knock } })
    world.works(`${says} a guest`, admitted)
    if (says === 'admit' && (admitted.ok || admitted.status === 0)) {
      world.guest_let_in(person, id, asked_ms)
    }
    const polled = await guest.ask('/api/multiplayer/knock/poll', { json: { id: knock, secret } })
    world.note(`${person.name} is ${polled.json?.state ?? polled.status}`)
    world.works('be let in as a guest', polled)
    for (const [, value] of guest.cookies) world.secret(value, 'guest token', person)
    const me = (polled.json?.guest as { id?: string } | undefined)?.id
    if (me !== undefined) world.guest_ids.set(guest, me)
    const opened = await guest.open(`/s/${id}`)
    if (says === 'admit') world.works('open the board as a guest', opened)
  },
}

// The time of a guest who is sent away is over, or that of all who were let in to a board.
function guests_end(world: World, board: string, json: Json): void {
  const now_ms = world.clock.elapsed_ms()
  for (const browser of world.browsers) {
    const { person } = browser
    const meant = json.all === true || world.guest_ids.get(browser) === json.guest_id
    if (person.kind === 'guest' && meant) person.end(now_ms, board)
  }
}

// Whoever asked for it: also a step that sends again what was asked before knows nothing of guests.
const path_kick = '/api/multiplayer/kick'
function guests_watch(world: World): void {
  const { network } = world
  const { on_request, on_sent } = network
  const asked = new WeakMap<Sent, { readonly board: string; readonly json: Json }>()
  network.on_request = (from, request, about) => {
    on_request?.(from, request, about)
    const { pathname, searchParams } = new URL(request.url)
    const board = searchParams.get('session')
    if (pathname !== path_kick || board === null) return
    void request.clone().arrayBuffer().then((bytes) => {
      const json = json_of(new Uint8Array(bytes))
      if (json !== null) asked.set(about, { board, json })
    }, () => {})
  }
  network.on_sent = (to, about, bytes) => {
    const one = asked.get(about)
    asked.delete(about)
    if (one !== undefined && about.status! < 300) guests_end(world, one.board, one.json)
    on_sent?.(to, about, bytes)
  }
}

const guest_sent_away: Step = {
  name: 'a guest is sent away', weight: 1, calm: true,
  run: async (world, prng) => {
    const guests = [...world.guest_ids]
    if (guests.length === 0) return
    const [guest, guest_id] = pick(prng, guests)
    const board = guest.person.rights.at(-1)?.board
    if (board === undefined) return
    const json = prng.chance(0.3) ? { all: true } : { guest_id }
    const answer = await yours(world, prng).ask(`${path_kick}?session=${board}`, { json })
    world.note(`${guest.person.name} is sent away: ${answer.status}`)
  },
}

const people_talk: Step = {
  name: 'people talk', weight: 3, calm: true,
  run: async (world, prng) => {
    const now_ms = world.clock.elapsed_ms()
    const guests = world.browsers.filter((one) => one.person.kind === 'guest' && (!world.calm ||
      (world.guest_ids.has(one) && one.person.rights.some(({ until_ms }) => until_ms > now_ms))))
    const browser = guests.length > 0 && prng.chance(0.6) ? pick(prng, guests) : yours(world, prng)
    const boards = (await boards_list(world.stage)).sessions.map(({ id }) => id)
    if (world.calm && boards.length === 0) return
    const board = browser.person.rights.at(-1)?.board ??
      pick(prng, world.calm ? boards : [...boards, 'default'])
    const path = `/api/multiplayer/chat?session=${board}`
    if (prng.chance(0.5)) return browser.ask(path)
    const mark = world.mark('people message', browser.person, board)
    const said = await browser.ask(path, { json: { text: world.words(prng, mark, 4000) } })
    return world.works('say something to the people on a board', said)
  },
}

const owner_named: Step = {
  name: 'the person gives their name', weight: 0.7, calm: true,
  run: async (world, prng) => {
    const mark = world.mark('owner name', world.you, null)
    const name = world.words(prng, mark, 24, 0.1)
    const named = await yours(world, prng).ask('/api/multiplayer/name', { json: { name } })
    return world.works('give one’s name', named)
  },
}

const effects: Effect[] = [
  {
    path: '/api/multiplayer/name',
    slot: ({ name }) => ({
      name: 'owner name', value: clean(name),
      read: async ({ stage }) => (await stage.ask('/api/multiplayer/name')).json?.name,
    }),
  },
]

const steps: Step[] = [
  device_added, device_removed, device_visits, guest_comes, guest_sent_away, people_talk,
  owner_named,
]

export const people_kit: Kit = {
  setup: guests_watch, begin: devices_at_first, steps, effects,
}
