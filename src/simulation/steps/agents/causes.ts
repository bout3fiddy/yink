// Why something an agent was asked does not end, where the run can tell: said in the key of a
// finding, so that one with a cause that is known does not hide one without.

import { question_on, refused_of, taken_along } from '../../agents/acks'
import { ahead_ms, ledger_of, type Answer } from '../../agents/ledger'
import type { Program } from '../../outside/program'
import type { World } from '../../world/world'
import type { Run } from './flows'
import { ended, open, there, type Chat, type Item } from './life'

// The agent of a board that goes by this name.
function agent_named(world: World, board: string, chat: Chat, label: string) {
  const ledger = ledger_of(world)
  const id = chat.members?.find((one) => one.label === label)?.id
  return [...ledger.agents.values()].find((one) =>
    one.board === board && id !== undefined && ledger.member(one) === id)
}

// Whether the program of an agent waits for the person, and no request on the board says so: what
// it asks about the request of another agent is shown nowhere, and of two questions that come at
// once the page may show the one that no longer waits.
function asks_unseen(world: World, board: string, chat: Chat, label: string): string | null {
  const asked = (chat.asked ?? []).filter((one) => one.to === label && !ended(one))
  if (asked.some(({ id }) => question_on(world, id))) return seen_by_none
  const agent = agent_named(world, board, chat, label)
  if (agent === undefined ||
    ![...ledger_of(world).asking].some((one) => one.agent === agent) ||
    (chat.items ?? []).some((item) => item.claim?.label === label && !ended(item) && open(item))) {
    return null
  }
  return asked.length > 0 ? seen_by_none : `${seen_by_none}, but an earlier question`
}
const seen_by_none = ', its agent asks what nobody is shown'

// Whether the file that says which agents there are is empty.
const agents_forgotten = ({ mac }: World): boolean =>
  mac.files.text(`${mac.home}/.config/tldraw-sync/agents.toml`)?.trim() === ''

// Whether the program by which agents hear is not where the file of agents says: none that starts
// then listens to its board.
export function hears_gone({ mac }: World): boolean {
  const text = mac.files.text(`${mac.home}/.config/tldraw-sync/agents.toml`) ?? ''
  return [...text.matchAll(/^transcriber = "([^"]+)"/gm)].some(([, file]) =>
    mac.files.text(file!) === null)
}
export const deaf = ', what its agent hears with is gone'

// For so long after it woke an agent the board does not wake it again: `wake_wait_ms` in
// src/server/agents_asleep.ts.
const wake_wait_ms = 60_000

// Whether the agents that are to answer sleep, and the program the board started to wake one, for
// this request or just before it, could not be started or was killed before it began.
function woken_in_vain(
  { mac }: World, board: string, { sleeping = [] }: Chat, for_it: string[], sent_ms: number,
): boolean {
  if (for_it.length === 0 || !for_it.every((label) => sleeping.includes(label))) return false
  const since_ms = sent_ms - wake_wait_ms
  const wakes = ({ options: { argv }, started_ms }: Program) => started_ms >= since_ms &&
    argv.includes('--adopt') && argv.includes(board)
  const last = mac.ended.filter(({ program }) => wakes(program)).at(-1)
  if ([...mac.programs.values()].some(wakes) || last?.ending.code === 0) return false
  return last !== undefined ||
    mac.refused_ms.some((ms) => ms >= since_ms && ms <= sent_ms + wake_wait_ms)
}

// Whether the agents that are to answer sleep, and the last one that was woken there was told to
// end, and went back to sleep, before it took up any work: its own log says so.
function woken_and_ended(
  { mac, place }: World, board: string, { sleeping = [] }: Chat, for_it: string[],
): boolean {
  if (for_it.length === 0 || !for_it.every((label) => sleeping.includes(label))) return false
  const wakes = ({ options: { argv } }: Program) =>
    argv.includes('--adopt') && argv.includes(board)
  if ([...mac.programs.values()].some(wakes)) return false
  const last = mac.ended.filter(({ program }) => wakes(program)).at(-1)
  const text = last && mac.files.text(`${place.data}/agents/${board}-${last.program.pid}.log`)
  return text !== undefined && text !== null && text.includes('ending: SIGTERM: asleep') &&
    !text.includes(' waking ')
}

// Why the board shows no answer to a request that was answered, by what it refused of what the
// agent's program told it.
export function refused_cause(world: World, id: string): string {
  const refused = refused_of(world, id)
  if (refused.length === 0) return ''
  const failed = refused.find(({ status }) => status === 503)
  if (failed?.state === 'received') return ', and the board could not keep that it was taken'
  if (failed !== undefined) return ', and the board could not keep the answer'
  const with_another = taken_along(world, id) ||
    ledger_of(world).answers.some(({ ids }) => ids.length > 1 && ids.includes(id))
  return with_another ? ', in a turn with another'
    : `, and it was refused: ${refused.at(-1)!.status} to ${refused.at(-1)!.state}`
}

// Whether the program of an agent ended right after it gave its answer, so that its host may have
// heard of the end before the answer.
const at_once_ms = 200
export const cut_answer = ({ end, program_ended_ms }: Answer): string =>
  end === 'answered' && program_ended_ms !== null && program_ended_ms <= at_once_ms
    ? ', its program ended as it answered' : ''

export const names_nobody = ({ claim, text }: Item, { members = [] }: Chat): boolean => {
  const name = /^@(.+?) /.exec(text ?? '')?.[1]?.toLowerCase()
  return claim === undefined && name !== undefined &&
    !members.some(({ label }) => label.toLowerCase().startsWith(name))
}

// Whether the program that looks after an agent is one of an earlier release: it runs on after an
// update, for as long as its agent stays.
function host_older(world: World, board: string, label: string): boolean {
  const { files, programs } = world.mac
  return [...programs.values()].some(({ options: { argv }, pid, started_ms }) =>
    argv.includes('agent-host') && started_ms < world.older_until_ms &&
    files.text(`${world.place.data}/agents/${board}-${pid}.log`)?.includes(` as ${label}\n`))
}

const earlier = ', its agent’s program is of an earlier release'

// Whether the last agent that was started for a board got no place there, as its own log says.
function came_in_vain({ mac, place }: World, board: string): boolean {
  const last = mac.ended.filter(({ program: { options: { argv } } }) =>
    argv.includes('agent-host') && argv.includes(board)).at(-1)
  const text = last && mac.files.text(`${place.data}/agents/${board}-${last.program.pid}.log`)
  return text?.includes('ending: could not join') === true
}

export function request_cause(world: World, board: string, chat: Chat, item: Item): string {
  if (names_nobody(item, chat)) return ', it names an agent that left'
  // One that nobody took waits for the one it names, or for whoever is free.
  const words = item.text?.toLowerCase() ?? ''
  const named = chat.members?.find(({ label }) => words.startsWith(`@${label} `.toLowerCase()))
  const taker = item.claim ?? named
  const for_it = taker === undefined ? there(chat) : [taker.label]
  const unseen = for_it.map((label) => asks_unseen(world, board, chat, label))
  if (unseen.length > 0 && unseen.every((one) => one !== null)) return unseen[0]!
  if (item.claim === undefined && agents_forgotten(world)) return ', no agent is known any more'
  const { answers, requests } = ledger_of(world)
  if (answers.some(({ ids }) => ids.includes(item.id))) {
    return `, though it was answered${refused_cause(world, item.id)}`
  }
  const sent = requests.find(({ request_id }) => request_id === item.request_id)
  if (taker !== undefined && host_older(world, board, taker.label)) {
    return earlier
  }
  if (item.state !== 'queued') return ''
  if (there(chat).length === 0 && came_in_vain(world, board)) return ', no agent could join'
  if (hears_gone(world)) return deaf
  if (woken_and_ended(world, board, chat, for_it)) return ', its agent was woken and told to end'
  if (sent?.outcome === 'unknown') return ', the person was told that it failed'
  return sent !== undefined && woken_in_vain(world, board, chat, for_it, sent.sent_ms)
    ? ', the program that was to wake its agent did not begin' : ''
}

export const asked_cause = (world: World, board: string, chat: Chat, to: string): string =>
  asks_unseen(world, board, chat, to) ??
  (agents_forgotten(world) ? ', no agent is known any more'
    : host_older(world, board, to) ? earlier : '')

// Whether Yink's own note of when its stream began is of a later date than the run: the clock was
// ahead then, and was put right since (src/shared/board_stream.ts).
function stream_later(world: World, run: Run): boolean {
  const text = world.mac.files.text(`${world.place.data}/stream.state`) ?? ''
  const [, began] = /"started_at_ms":(\d+)/.exec(text) ?? []
  return began !== undefined && Number(began) > run.started_at_ms
}

// How the last program that was started for a run ended, or null while one is there.
function host_ended(world: World, run: Run): 'killed' | 'by itself' | null {
  const { programs, ended: gone } = world.mac
  const for_it = ({ options }: Program) => options.argv.includes('agent-host') &&
    (options.argv.includes(run.request_id) || options.argv.includes(run.id))
  if ([...programs.values()].some(for_it)) return null
  const last = gone.filter(({ program }) => for_it(program)).at(-1)
  if (last === undefined) return null
  return last.ending.code === 0 ? 'by itself' : 'killed'
}

export function run_cause(world: World, chat: Chat | undefined, run: Run): string {
  const item = chat?.items?.find((one) => one.request_id === run.request_id)
  if (item !== undefined && ended(item)) {
    return `, though its request has ended${
      stream_later(world, run) ? ', made before the stream of its board began' : ''}`
  }
  if (run.started_at_ms - ahead_ms(world) < world.older_until_ms) {
    return ', begun by an earlier release'
  }
  const host = host_ended(world, run)
  if (host === 'killed') return ', the program of its agent was killed'
  if (host !== null && item?.state === 'queued') return ', the program of its agent left without it'
  if (chat === undefined) return ', its board is gone'
  // Told to end, as the computer is to restart, it takes its leave of the board.
  const taker = item?.state === 'working' ? item.claim?.label : undefined
  if (host !== null && taker !== undefined && !there(chat).includes(taker)) {
    return ', the program of its agent left in the midst of it'
  }
  return item === undefined ? '' : ` (${item.state}${request_cause(world, run.board, chat, item)})`
}
