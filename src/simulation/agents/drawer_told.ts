// What a program that draws for an agent says it drew reaches somebody: it is said on the board, or
// told to the agent that waits for it.

import type { Program } from '../outside/program'
import type { Mark } from '../world/marks'
import type { World } from '../world/world'
import { ledger_of } from './ledger'
import { untroubled } from './untroubled'

// Longer than an agent waits for a drawing, and than the board needs to show it.
const told_ms_max = 90_000

export function drawing_followed(world: World, program: Program, mark: Mark): void {
  const host = program.parent
  const { board } = mark
  if (host === null || board === null) return
  const well = untroubled(world)
  const asked = (path: string) => world.stage.ask(`${path}${board}`)
  world.clock.after(told_ms_max, null, () => void (async () => {
    const agent = [...ledger_of(world).agents.values()].find(({ hosts }) => hosts.has(host))
    if (host.gone || agent === undefined || agent.ended_ms !== null || !well()) return
    const { ok, text } = await asked('/api/whiteboard/chat?session=')
    if (!ok || !well() || host.gone || text.includes(mark.word)) return
    // One that waited too long is told to look at the board.
    const told = world.mac.ended.some(({ program: { name, printed: { out } } }) =>
      name === 'yink whiteboard-draw' && (out.includes(mark.word) || out.includes('unconfirmed')))
    if (told) return
    world.finding('every request is done once', 'a drawing that was done is told to nobody',
      'What the program that draws for an agent said it drew is neither on the board nor told to ' +
      'the agent.', `${mark.word} of ${program.name} ${program.pid} on ${board}`)
  })())
}
