// Agents of one board with names that are alike: the same, in other letters, one the beginning of
// another, one that is a word of Yink's own. They come from the page and from a terminal. Whoever
// is asked by name is the one that has it in hand, is shown with it and answers it, also with all
// asked at once, and whoever is ended by name is the one that goes.

import { ledger_of } from '../../agents/ledger'
import { untroubled } from '../../agents/untroubled'
import { pick, shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { agent_joins } from './by_hand'
import {
  agent_start, board_some, chat_read, there, whiteboard, type Chat, type Item,
} from './life'
import { all_rests, awake } from './terminal'
import { asked, outcomes } from './turn_ends'

const members_most = 5
const comes_most = 3
type Member = { readonly id: string; readonly label: string }

const alike = (prng: Prng, label: string): string => pick(prng, [
  label, label, label.toLowerCase(), label.toUpperCase(), `${label} 2`, `${label}2`, `${label}.`,
  label.slice(0, -1), `${label}son`, `${label} ${label}`, ` ${label} `, `@${label}`,
  `${label}\u200b`, `${label}-1`, `“${label}”`, 'all', 'Ada', 'agent', 'Claude', '1',
])

async function some_come(world: World, prng: Prng, board: string): Promise<void> {
  const ledger = ledger_of(world)
  for (let count = 0; count < comes_most; count += 1) {
    const members = (await chat_read(world.stage, board))?.members ?? []
    if (members.length >= members_most || !world.serving()) return
    const name = alike(prng, members.length === 0 ? 'Finch' : pick(prng, members).label)
    if (name.trim() === '') continue
    if (prng.chance(0.5)) await agent_joins(world, prng, board, { hears: 'nothing' }, name)
    else {
      ledger.names_next.splice(0, ledger.names_next.length, name)
      await agent_start(world, prng, world.stage, board)
      await settled(world, 2000)
      ledger.names_next.length = 0
    }
  }
}

const here = (chat: Chat | null): Member[] =>
  (chat?.members ?? []).filter(({ label }) => there(chat).includes(label))

// Those who have a name that another one of them has too cannot be asked by it.
function reached_check(world: World, to: Member, members: readonly Member[], item: Item): void {
  const ledger = ledger_of(world)
  const names = members.map(({ label }) => label).join(', ')
  const about = `“@${to.label}” (${to.id})\n${JSON.stringify(item)}\nof ${names}`
  if (item.claim !== undefined && item.claim.id !== to.id) {
    world.finding('what is somebody’s stays theirs', 'another agent has what one was asked',
      'An agent was asked by its name, and another one has the request.', about)
  }
  const by = ledger.answers.filter(({ ids }) => ids.includes(item.id))
    .map(({ agent }) => ledger.member(agent)).filter((id) => id !== null && id !== to.id)
  if (by.length > 0) {
    world.finding('what is somebody’s stays theirs', 'another agent answers what one was asked',
      'An agent was asked by its name, and another one answered.', `${about}\nby ${by.join(' ')}`)
  }
}

async function all_asked(world: World, prng: Prng, board: string): Promise<void> {
  const members = here(await chat_read(world.stage, board))
  const sent = new Map<string, Member>()
  for (const to of shuffled(prng, members)) {
    const id = await asked(world, prng, board, `@${to.label} `)
    if (id !== null) sent.set(id, to)
  }
  const items = await outcomes(world, prng, board, [...sent.keys()])
  const now = here(await chat_read(world.stage, board))
  for (const item of items) {
    const to = sent.get(item.id)!
    // One that went, or got another name meanwhile, is not there to be asked.
    if (now.some(({ id, label }) => id === to.id && label === to.label)) {
      reached_check(world, to, members, item)
    }
  }
}

async function one_ended(world: World, prng: Prng, board: string): Promise<void> {
  const ledger = ledger_of(world)
  const before = (await chat_read(world.stage, board))?.members ?? []
  if (before.length < 2) return
  const { id, label } = pick(prng, before)
  const answer = await world.stage.ask(`${whiteboard}agent/end?session=${board}`,
    { json: { agent: label } })
  if (!answer.ok) return
  ledger.ended(board, id)
  await settled(world, 2000)
  const chat = await chat_read(world.stage, board)
  if (chat === null) return
  const after = chat.members ?? []
  const right = before.every((one) => after.some((now) => now.id === one.id) !== (one.id === id))
  if (right) return
  world.finding('what is somebody’s stays theirs', 'another agent is ended than was named',
    'An agent was ended by its name, and those left are not all the others.',
    `“${label}” (${id})\nbefore ${JSON.stringify(before)}\nafter ${JSON.stringify(after)}`)
}

async function names_tried(world: World, prng: Prng): Promise<void> {
  if (!world.serving()) return
  await awake(world)
  const board = await board_some(world, prng, world.stage)
  if (board === null) return
  const quiet = untroubled(world)
  const [step, calm] = [world.step, world.calm]
  const well = () => quiet() && world.step === step && world.calm === calm
  ledger_of(world).calm_down()
  await all_rests(world, prng, board)
  await some_come(world, prng, board)
  await all_rests(world, prng, board)
  if (!well()) return
  await all_asked(world, prng, board)
  if (!well()) return
  await one_ended(world, prng, board)
  await all_rests(world, prng, board)
  if (well()) await all_asked(world, prng, board)
  const { members = [] } = await chat_read(world.stage, board) ?? {}
  world.note(`asked by name: ${members.map(({ label }) => label).join(', ')}`)
}

export const name_steps: readonly Step[] = [
  { name: 'agents of names alike are asked and ended', weight: 2, calm: true, run: names_tried },
]
