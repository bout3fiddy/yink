// A time in which nobody does anything, for up to an hour: the pages stay open, the agents wait.
// Nothing that was told goes away by itself then, and no program is busy.

import type { Prng } from '../prng'
import { differences, told } from './checks'
import { of_the_program, written_by_agents } from './moves'
import { settled } from './run'
import { places_open } from './unfinished'
import type { View } from './views'
import type { World } from './world'

const minutes_max = 60
// Until what was just begun has come to an end: an attempt that is made once more, and the agent
// of a workflow, which leaves when its run is over.
const before_ms = 2 * 60_000
const waits_max = 15
// An agent that had nothing to do for so long leaves its board by itself.
const leaves_after_ms = 48 * 3600_000

// These end when their time is over: links and codes, those at the door, and guests let in.
const ends_by_time = [
  /^\/api\/multiplayer\/chat (changes|invites|knocks|guests)\b/,
  // An agent whose program ended is started again by what looks after it.
  /^\/api\/status linked$/,
]
// Counted by the day, the newest last: they move on at midnight.
const by_day = [/ days( #)+$/]

type Chat = { members?: { id: string }[] }
const members_of = (view: View): string[] => [...view].flatMap(([address, json]) =>
  address.startsWith('/api/whiteboard/chat') ? (json as Chat).members ?? [] : [])
  .map(({ id }) => id)

function one_left({ clock }: World, before: View, after: View): boolean {
  if (clock.elapsed_ms() < leaves_after_ms) return false
  const there = new Set(members_of(after))
  return members_of(before).some((id) => !there.has(id))
}

export async function idle_check(world: World, prng: Prng): Promise<void> {
  const minutes = prng.between(5, minutes_max)
  world.note(`nobody does anything for ${minutes} minutes`)
  for (const leave of world.leaves) await leave(false)
  await settled(world, before_ms)
  let before = await told(world)
  const at_work = () => world.work_goes_on.some((goes_on) => goes_on())
  for (let count = 0; count < waits_max; count += 1) {
    if (places_open(before).length === 0 && !at_work()) break
    await settled(world, before_ms)
    before = await told(world)
  }
  if (!world.serving() || places_open(before).length > 0 || at_work()) return
  const { server, rates, agents_did } = world
  rates.idle_begin()
  await settled(world, minutes * 60_000)
  rates.idle_end(minutes)
  if (world.agents_did > agents_did) return world.note('an agent did something by itself meanwhile')
  // One that ended has said so.
  if (!world.serving() || world.server !== server) return
  const after = await told(world)
  if (one_left(world, before, after)) return world.note('an agent left meanwhile')
  differences(world, before, after, {
    words: `Nobody did anything for ${minutes} minutes`, key: 'by itself',
    exempt: [...of_the_program, ...ends_by_time, ...written_by_agents, ...by_day],
  })
}
