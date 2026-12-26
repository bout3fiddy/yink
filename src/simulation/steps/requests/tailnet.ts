// Some people have their devices in a private network of their own, Tailscale. The code to pair a
// device with then leads there, where that is sure to lead to the board and to nobody else.

import { header_board_stage } from '../../../shared/whiteboard'
import { pick, prng_fork, prng_named } from '../../outside/chance'
import { Meetings } from '../../outside/meetings'
import { tail_name, Tailnet, type Front } from '../../outside/tailnet'
import type { Browser } from '../../world/browser'
import { PageRoad } from '../../world/page_road'
import { Person } from '../../world/person'
import { way_fell } from '../../world/roads'
import { settled, type Check, type Kit } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { port } from '../../yink/install'
import { boards_list } from '../boards'

const tailnets = new WeakMap<World, Tailnet>()
const away_ms_max = 30 * 60_000
// What Yink learnt of it a moment ago it may still say.
const learnt_ms = 4000

const tailnet_changes: Step = {
  name: 'the private network of the devices changes', weight: 1.5,
  run: (world, prng) => {
    const tailnet = tailnets.get(world)
    if (tailnet === undefined) return
    if (prng.chance(0.4)) tailnet.odd = true
    else tailnet.state = pick(prng, ['Stopped', 'NeedsLogin', 'Starting'] as const)
    world.note(`the private network: ${tailnet.odd ? 'odd answers' : tailnet.state}`)
    world.network.changed()
    world.clock.after(prng.between(1000, away_ms_max), null, () => again(world))
  },
}

function again(world: World): void {
  const tailnet = tailnets.get(world)
  if (tailnet === undefined) return
  tailnet.odd = false
  tailnet.state = 'Running'
  world.network.changed()
}

// Another person's device that was let into the private network, as in a company's.
const others = new WeakMap<World, Browser>()
const other_looks: Step = {
  name: 'somebody else in the private network looks', weight: 1,
  run: async (world, prng) => {
    const tailnet = tailnets.get(world)
    if (tailnet === undefined) return
    const known = others.get(world)
    const other = known ??
      world.device(new Person('somebody in the private network', 'stranger'), 'phone', 'other')
    if (known === undefined) {
      others.set(world, other)
      other.computer.host.lan = 'a café'
      other.road_make = null
      tailnet.join(other.computer.host)
    }
    const own = tailnet.address(world.mac.host)
    other.origin = tailnet.front !== 'none' && prng.chance(0.6) ? `https://${tail_name}`
      : `http://${own ?? '100.101.1.1'}:${port}`
    const { sessions } = await boards_list(world.stage)
    const board = sessions.length === 0 ? 'default' : pick(prng, sessions).id
    const path = pick(prng, ['/', `/s/${board}`, '/api/sessions', '/api/todos', '/api/settings',
      `/api/pairing?session=${board}`, `/api/whiteboard/chat?session=${board}`])
    const headers = prng.chance(0.4) && { [header_board_stage]: 'browser-qr' }
    const answer = path.startsWith('/api/') ? await other.ask(path, { headers: { ...headers } })
      : await other.open(path)
    world.note(`somebody in the private network asks ${other.origin}${path}: ${answer.status}`)
  },
}

// The code on the screen of the computer leads to this board, by a way that is there.
const leads_here: Check = async (world) => {
  const tailnet = tailnets.get(world)
  if (tailnet === undefined || !world.serving()) return
  again(world)
  await settled(world, learnt_ms)
  const board = (await boards_list(world.stage)).sessions[0]?.id ?? 'default'
  const { json } = await world.stage.ask(`/api/pairing?session=${board}`,
    { headers: { [header_board_stage]: 'browser-qr' } })
  if (typeof json?.url !== 'string') return
  const at = new URL(json.url)
  const { host } = world.mac
  // On the internet it is anybody's to try.
  const open_to_all = at.hostname === tail_name && tailnet.front === 'internet'
  const known = [host.address, tailnet.address(host), ...host.names]
  if (!open_to_all && (known.includes(at.hostname) || world.roads !== null)) return
  world.finding('nobody gets in where nobody should', 'the code to pair with leads elsewhere',
    'The code on the screen leads where the board is not, or where everybody may come.', json.url)
}

export const tailnet_kit: Kit = {
  share: 0.25,
  setup: (world) => {
    // A board with an address on the internet offers that one first.
    if (world.roads !== null) return
    const prng = prng_named(world.seed, 'tailnet')
    const front = pick<Front>(prng, ['none', 'none', 'private', 'internet'])
    const tailnet = new Tailnet(world.network, world.mac, prng, front, port, () => world.quiet)
    tailnets.set(world, tailnet)
    // A page at an https address meets its computer straight away, here too.
    const meetings = front === 'none' ? null : new Meetings(world.network, prng_fork(prng, 'met'))
    meetings?.routers.set('home', { address: '81.2.69.142', six: null, ports: 'kept',
      ways: new Map() })
    // The person's own devices are all in it.
    world.on_device = (browser) => {
      if (browser.person === world.you) tailnet.join(browser.computer.host)
      if (meetings === null) return
      browser.road_make = (one) => new PageRoad({
        meetings, pack: world.packs.roads, failed: (error) => way_fell(world, error),
        asks: () => {},
      }, one)
    }
  },
  steps: [tailnet_changes, other_looks],
  checks: [leads_here],
}
