// The board reached from anywhere: devices that leave home and come back, what routers and the
// networks in between do meanwhile, and strangers at the board's address on the internet.

import { device_cookie } from '../../shared/relay_frames'
import { pick, prng_named } from '../outside/chance'
import { address_new, router_kind } from '../outside/router'
import type { Prng } from '../prng'
import type { Browser } from '../world/browser'
import { elsewhere, Roads } from '../world/roads'
import { waited, type Kit } from '../world/run'
import type { Step } from '../world/step'
import type { World } from '../world/world'
import { zone } from '../yink/cloud'

const minute_ms = 60_000
// A code to pair a device with counts for a few minutes, while the board runs.
const code_ms_max = 11 * minute_ms
// What was opened at the router for a meeting is given back soon after its end, though the first
// asking is lost: it is asked again twice a minute.
const given_back_ms = 2 * minute_ms

const hex = (prng: Prng, count: number) =>
  Array.from({ length: count }, () => prng.below(16).toString(16)).join('')

const device_leaves: Step = {
  name: 'a device leaves home', weight: 2,
  run: (world, prng) => {
    const { roads, network, clock } = world
    const device = roads?.device_pick(prng, () => true) ?? null
    if (roads === null || device === null) return
    const { host } = device.computer
    const lan = pick(prng, [...elsewhere, 'home', 'mobile'])
    if (lan === host.lan) return
    // One network is gone before the other is there, for a moment or longer.
    const between_ms = prng.chance(0.4) ? 0 : prng.below(prng.chance(0.8) ? 3000 : 5 * minute_ms)
    if (between_ms > 0) {
      network.reach_set(host, 'down')
      roads.tell(device, 'offline')
    }
    clock.after(between_ms, null, () => {
      roads.carry(device, world.quiet ? 'home' : lan)
      if (between_ms > 0) network.reach_set(host, 'up')
      roads.tell(device)
    })
  },
}

const network_manner: Step = {
  name: 'another network changes how it gives out ports', weight: 0.4,
  run: (world, prng) => {
    const { roads } = world
    if (roads === null) return
    const lan = pick(prng, elsewhere)
    roads.meetings.routers.get(lan)!.ports = roads.manner()
    world.note(`${lan} now gives ports: ${roads.meetings.routers.get(lan)!.ports}`)
    world.network.changed()
  },
}

const router_restarts: Step = {
  name: 'the router at home restarts', weight: 0.8,
  run: (world, prng) => {
    const { roads, network, clock } = world
    if (roads === null) return
    const moved = prng.chance(0.5)
    // Another one is put in its place, or the provider has it do things otherwise.
    const kind = prng.chance(0.4) ? router_kind(prng) : undefined
    const for_ms = prng.between(5000, 90_000)
    world.note(`the router restarts for ${for_ms} ms${moved ? ', with another address after' : ''}${
      kind ? `, and is another: ${JSON.stringify(kind)}` : ''}`)
    network.cut_off_set('home', true)
    clock.after(for_ms, null, () => {
      roads.home.restart(moved ? address_new(prng) : undefined, kind)
      network.cut_off_set('home', false)
    })
  },
}

// The ports Yink had are free after a while, or since the router started anew.
const router_shared: Step = {
  name: 'another device at home has the router let something in', weight: 1,
  run: (world, prng) => {
    const port = world.roads?.home.other_asks(prng) ?? null
    if (port !== null) world.note(`another device has the router let something in at port ${port}`)
  },
}

const router_deaf: Step = {
  name: 'the router at home does not hear or answer as it should', weight: 0.8,
  run: (world, prng) => {
    const { roads } = world
    if (roads === null) return
    roads.home.deaf_per_thousand = pick(prng, [0, 300, 1000])
    roads.home.unheard_per_thousand = pick(prng, [0, 300, 1000])
    roads.home.odd_per_thousand = pick(prng, [0, 0, 300, 1000])
    roads.home.late_ms_max = pick(prng, [0, 0, 1000, 30_000])
    world.clock.after(prng.between(1000, 10 * minute_ms), null, () => {
      roads.home.well()
    })
  },
}

const home_cut_off: Step = {
  name: 'the internet is gone at home', weight: 0.8,
  run: (world, prng) => {
    if (world.roads === null) return
    const lan = prng.chance(0.7) ? 'home' : pick(prng, elsewhere)
    const for_ms = prng.between(100, prng.chance(0.7) ? minute_ms : 60 * minute_ms)
    world.note(`${lan} has no internet for ${for_ms} ms`)
    world.network.cut_off_set(lan, true)
    world.clock.after(for_ms, null, () => world.network.cut_off_set(lan, false))
  },
}

const cloud_trouble: Step = {
  name: 'the handshake server is not well', weight: 1,
  run: (world, prng) => {
    const { roads, network, clock } = world
    if (roads === null) return
    const what = pick(prng, ['restarts', 'restarts', 'away', 'the server that tells addresses'])
    world.note(`the handshake server: ${what}`)
    if (what === 'restarts') return void roads.cloud.handshake.restart()
    const for_ms = prng.between(100, 5 * minute_ms)
    if (what === 'away') {
      const host = pick(prng, roads.cloud.hosts)
      network.reach_set(host, prng.chance(0.5) ? 'hung' : 'down')
      return void clock.after(for_ms, null, () => network.reach_set(host, 'up'))
    }
    roads.meetings.outside_told = false
    clock.after(for_ms, null, () => roads.meetings.outside_told = true)
  },
}

const page_seen_again: Step = {
  name: 'a page is looked at again', weight: 0.8,
  run: (world, prng) => {
    world.roads?.device_pick(prng, ({ road }) => road?.open === true)?.road!.tell('shown')
  },
}

// Somebody who knows the board's address, or a wrong one, and tries what others were given.
const stranger_at_address: Step = {
  name: 'a stranger comes to the address', weight: 1,
  run: async (world, prng) => {
    const { roads } = world
    const known = roads?.device_pick(prng, () => true) ?? null
    if (roads === null || known === null) return
    const browser = roads.stranger()
    browser.origin = prng.chance(0.8) ? known.origin : `https://${label_other(prng)}.${zone}`
    if (prng.chance(0.2)) return stranger_as_computer(world, prng, browser)
    browser.cookies.clear()
    // Whoever holds a code that still counts is let in: that is what it is for.
    const since_ms = world.clock.elapsed_ms() - code_ms_max
    const spent = [...world.codes_shown].filter(([, { at_ms, server }]) =>
      at_ms < since_ms || server !== world.server)
    const code = spent.length > 0 && prng.chance(0.6) ? pick(prng, spent)[0] : hex(prng, 32)
    const made_up = hex(prng, 64)
    roads.made_up.add(made_up)
    if (prng.chance(0.5)) browser.cookies.set(device_cookie, made_up)
    const path = pick(prng, ['/', `/?device=${code}`, `/s/default?device=${code}`])
    const visited = await browser.open(path)
    const offer = { type: 'offer', sdp: hex(prng, 200) }
    const [asked, json] = pick<readonly [string, unknown]>(prng, [
      ['/api/status', undefined], ['/api/direct', offer], ['/api/devices', undefined],
      ['/api/devices/pair', { code }], ['/api/direct/more', { id: 1 }], ['/', undefined],
      ['/api/direct', { ...offer, type: 'pranswer' }], ['/api/pairing', undefined],
    ])
    const answer = await browser.ask(asked, { json })
    world.note(`somebody at ${browser.origin} is answered ${visited.status}, ${answer.status}`)
    const token = browser.cookies.get(device_cookie)
    if (token === undefined || roads.made_up.has(token)) return
    world.finding('nobody sees what is not theirs', 'a stranger is paired',
      'Somebody whose code no longer counts was given a device’s token.',
      `${path} was answered ${visited.status}, ${asked} ${answer.status}`)
  },
}

const label_other = (prng: Prng) => Array.from({ length: 26 }, () => prng.below(8) + 2).join('')

// The computer's own connection to the handshake server is for whoever has the secret.
function stranger_as_computer(world: World, prng: Prng, { computer, program, origin }: Browser) {
  const url = `${origin.replace(/^http/, 'ws')}/.relay/mac`
  const headers = prng.chance(0.8) && { authorization: `Bearer ${hex(prng, 64)}` }
  const socket = computer.network.connect(program.place, url, { ...headers })
  socket.addEventListener('open', () => {
    world.finding('nobody sees what is not theirs', 'a stranger stands in for the computer',
      'The handshake server took somebody without the secret for the computer.', url)
  })
}

const steps: Step[] = [
  device_leaves, network_manner, router_restarts, router_shared, router_deaf, home_cut_off,
  cloud_trouble,
  page_seen_again, stranger_at_address,
]

// A way that leads in from outside is there for a meeting, and at no other time.
async function ways_check(world: World): Promise<void> {
  const { roads, mac } = world
  if (roads === null) return
  const left = () => {
    const met = roads.meetings.ports_met(mac.host)
    return roads.home.let_in(mac.host.address).filter(({ port }) => !met.has(port))
  }
  if (await waited(world, () => left().length === 0, given_back_ms)) return
  world.finding('nobody gets in where nobody should', 'a way in is left open at the router',
    'The router still lets in what was opened for a meeting that ended minutes ago.',
    left().map(({ port, until_ms }) => `port ${port}, until ${until_ms} ms`).join('\n'))
}

export const roads_kit: Kit = {
  // Most people reach their board so by now.
  share: 0.6,
  setup: (world) => {
    world.roads = new Roads(world, prng_named(world.seed, 'roads'))
  },
  steps,
  checks: [ways_check],
}
