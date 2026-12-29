import type { Agent } from '../../agents/ledger'
import { shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { json_of, type Recorded, type World } from '../../world/world'
import { boards_list } from '../boards'
import { anew } from '../requests/anew'
import { address_of, asker, said } from '../requests/other_ways'
import { agent_some, all_rests } from './terminal'

const kinds_max = 25
const own_headers = /^(authorization|x-board-.*)$/
const tries_max = 4

const right_of = (world: World, { person }: Agent): Record<string, string> | null => {
  const one = [...world.asked].reverse().find(({ by, headers }) =>
    by === person && headers.authorization !== undefined)
  return one === undefined ? null
    : Object.fromEntries(Object.entries(one.headers).filter(([name]) => own_headers.test(name)))
}

const board_id = /\b[0-9a-f]{16}\b/g
const names_board = ({ path, body }: Recorded): boolean =>
  /[0-9a-f]{16}/.test(path) ||
    /"(session|board)":"[0-9a-f]{16}"/.test(Buffer.from(body!).toString())

function as_theirs(
  asked: Recorded, agent: Agent, right: Record<string, string>, boards: ReadonlySet<string>,
): Recorded {
  const own = (text: string) => text.replace(board_id, (id) => boards.has(id) ? agent.board : id)
  const { cookie: _, ...headers } = asked.headers
  return {
    method: asked.method, path: own(asked.path), by: agent.person,
    headers: { ...headers, ...right },
    body: Buffer.from(own(Buffer.from(asked.body!).toString('latin1')), 'latin1'),
  }
}

function kinds_of_you(world: World): Recorded[] {
  const kinds = new Map<string, Recorded>()
  for (const one of world.asked) {
    if (one.by.kind !== 'you' || one.method !== 'POST' || json_of(one.body) === null ||
      !names_board(one)) continue
    const fields = Object.keys(json_of(one.body)!).sort().join()
    const { action } = json_of(one.body)!
    kinds.set(`${address_of(one)} ${fields} ${typeof action === 'string' ? action : ''}`, one)
  }
  return [...kinds.values()]
}

const spoken_elsewhere = ({ path, body }: Recorded, board: string): boolean =>
  Buffer.from(body!).includes('"audio":"') && !path.includes(board)

async function as_agent(world: World, prng: Prng): Promise<void> {
  if (!world.serving()) return
  const boards = new Set((await boards_list(world.stage)).sessions.map(({ id }) => id))
  let agent: Agent | null = null
  for (let tries = 0; tries < tries_max && agent === null; tries += 1) {
    agent = await agent_some(world, prng, [...boards])
  }
  const right = agent === null ? null : right_of(world, agent)
  if (agent === null || right === null) return
  const answers = new Map<string, string>()
  for (const one of shuffled(prng, kinds_of_you(world)).slice(0, kinds_max)) {
    if (spoken_elsewhere(one, agent.board)) continue
    const theirs = as_theirs(one, agent, right, boards)
    const by = asker(world, prng, theirs)
    if (by === null) continue
    answers.set(address_of(one), said(await by.asks(anew(world, prng, theirs))))
    by.ends()
  }
  world.note(`${agent.person.name} sends what the person sent: ${
    [...answers].map((pair) => pair.join(' ')).join(', ')}`)
  await settled(world, 1000)
  await all_rests(world, prng, agent.board)
  await told(world)
}

export const as_agent_steps: readonly Step[] = [
  { name: 'an agent sends what the person sent', weight: 2.5, calm: 3, after: 6, much: true,
    run: as_agent },
]
