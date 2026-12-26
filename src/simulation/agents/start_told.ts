// What an agent is told when its program starts: what the person keeps for every agent, as it is
// kept then, and nothing of what was replaced or refused before.

import type { Program } from '../outside/program'
import { whole_check } from '../world/whole'
import type { World } from '../world/world'

const kept_for_all = 'words to all agents'
// Yink reads what is kept right before it starts the program.
const reading_ms = 5000

export function start_told(world: World, program: Program, told: string): void {
  whole_check(world, 'An agent', 'what it is told as it starts', told)
  const kept = world.slots.since(kept_for_all, program.started_ms - reading_ms)
  if (kept === null) return
  const may = kept.may.map(String)
  // Only words of their own say where they are from. “default” is also the name of a board.
  const old = kept.not.map(String).find((words) => world.marks.in(words).length > 0 &&
    told.includes(words) && !may.some((now) => now.includes(words)))
  if (old !== undefined) {
    world.finding('told what is kept', 'an agent starts with old words to all',
      'An agent starts with words to all agents that the person replaced before.', old)
  }
  // The helper that draws is not told them, but what it is to draw.
  if (/You are the drawer/.test(told)) return
  if (!world.calm || may.some((words) => told.includes(words))) return
  world.finding('told what is kept', 'an agent starts without the words to all',
    'An agent starts without the words that the person wrote to all agents.',
    `${program.name} ${program.pid}\nmay be: ${JSON.stringify(may)}`)
}
