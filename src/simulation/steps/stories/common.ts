// What the stories share. A story does many things of one kind one after another while nothing
// else goes on, and holds each answer, and all that is told afterwards, against a small model of
// its own. The model is made from what Yink’s documentation promises, not from its source.

import { binding_headers } from '../../../cli/whiteboard_scope'
import type { Binding } from '../../../shared/whiteboard'
import { command_judged, command_start } from '../../agents/command_checks'
import { uuid_v7 } from '../../agents/commands_canvas'
import { ledger_of, type Agent } from '../../agents/ledger'
import type { Prng } from '../../prng'
import type { Json } from '../../world/effects'
import { settled, waited } from '../../world/run'
import type { World } from '../../world/world'
import { pages_left } from '../agents/away'
import { chat_read, request_noted } from '../agents/life'
import { program_asks } from '../requests/other_ways'
import { started_again } from '../requests/sent_again'

export const minute_ms = 60_000
export const hour_ms = 60 * minute_ms
export const day_ms = 24 * hour_ms
// The computer sleeps for most of a long time, and is awake for a while at its end.
const awake_ms = 3 * minute_ms
const stop_ms_max = minute_ms
// How much a story may do in all, in jobs of the clock, looked at between two of its parts: with
// many agents on a board, hours in which nothing happens are much work as well.
const jobs_most = 300_000

export function work_begins(world: World): { readonly over: () => boolean } {
  const { clock } = world
  const jobs = clock.jobs_count
  return { over: () => clock.jobs_count - jobs > jobs_most }
}

export type Told = { readonly ok: boolean; readonly status: number; readonly json: Json | null }

// An agent that has a place on a board, and does only what the story has it do.
export type Hand = {
  readonly agent: Agent
  readonly label: string
  readonly asks: (path: string, json: Json) => Promise<Told>
  readonly leaves: () => Promise<void>
}

// Null when the board has no room for one more.
export async function hand_made(world: World, prng: Prng, board: string): Promise<Hand | null> {
  const cwd = `${world.mac.home}/notes`
  world.mac.files.make_folder(cwd)
  const label = `Told${prng.below(1e6)}`
  const out = `${cwd}/${label}.binding`
  const made = { name: 'whiteboard-join', works: false,
    args: ['whiteboard-join', '--session', board, '--label', label, '--out', out, '--json'] }
  const child = command_start({ world, by: world.you, cwd, env: world.mac.env }, made)
  await command_judged(world, made, child)
  if (child.ending?.code !== 0) return null
  const ledger = ledger_of(world)
  ledger.joined(out, board)
  const agent = ledger.agents.get(out)!
  const headers = { 'content-type': 'application/json',
    ...binding_headers(JSON.parse(world.mac.files.text(out)!) as Binding) }
  const { asks, ends } = program_asks(world, agent.person)
  return {
    agent, label,
    asks: async (path, json) => {
      const { status, text } = await asks({
        by: agent.person, method: 'POST', path: `${path}?session=${board}`, headers,
        body: Buffer.from(JSON.stringify(json)),
      })
      return { ok: status >= 200 && status < 300, status, json: json_read(text) }
    },
    leaves: async () => {
      ends()
      const member = ledger.member(agent)
      const { members = [] } = await chat_read(world.stage, board) ?? {}
      const there = members.find(({ id }) => id === member)
      if (there === undefined) return
      await world.stage.ask(`/api/whiteboard/agent/end?session=${board}`,
        { json: { agent: there.label } })
      ledger.ended(board, member!)
    },
  }
}

function json_read(text: string): Json | null {
  try {
    return JSON.parse(text) as Json
  } catch {
    return null
  }
}

// A moment by both clocks of the computer: one of them may stand still while it sleeps.
export type Moment = { readonly ms: number; readonly awake_ms: number }

export const moment = ({ clock, mac }: World): Moment =>
  ({ ms: clock.elapsed_ms(), awake_ms: mac.awake_ms() })

// Whether so much time has gone by since then: null when only one of the two clocks says so.
export function gone_by(world: World, since: Moment, ms: number): boolean | null {
  const now = moment(world)
  if (now.ms - since.ms < ms) return false
  return now.awake_ms - since.awake_ms >= ms ? true : null
}

// How a long time goes by for the computer: all of it awake, asleep, or without the board.
export type Way = 'awake' | 'asleep' | 'off'

// A long time in which nobody is there. What it changes by itself is not what the story did. The
// answer is the date from which on the board was there all the time.
export async function time_passes(world: World, ms: number, way: Way = 'asleep'): Promise<number> {
  world.much_went_on = true
  const { mac, server } = world
  let from_ms = mac.date_ms()
  const away_ms = ms - awake_ms
  if (away_ms > awake_ms) pages_left(world, away_ms)
  if (way === 'off') {
    world.wanted = false
    server?.signal('SIGTERM')
    await waited(world, () => server === null || server.gone, stop_ms_max)
    // Off for hours, the computer does nothing else either.
    if (away_ms > hour_ms) mac.sleep(away_ms)
    await settled(world, Math.max(0, away_ms))
    world.board_start_again()
    await waited(world, () => world.serving(), stop_ms_max)
    from_ms = mac.date_ms()
    await settled(world, awake_ms)
  } else {
    if (way === 'asleep' && away_ms > awake_ms) {
      mac.sleep(away_ms)
      from_ms += away_ms
    }
    await settled(world, ms)
  }
  await world.stage.open('/')
  return from_ms
}

export async function restarted(world: World, prng: Prng): Promise<void> {
  world.much_went_on = true
  await started_again(world, prng.chance(0.5) ? 'SIGTERM' : 'SIGKILL')
}

// What the person asked the agents of a board, by the numbers the board gave it: what is there of
// it already, and as much more as is wanted. It waits for whoever comes to that board.
export async function asked_there(
  world: World, prng: Prng, board: string, wanted: number,
): Promise<string[]> {
  const { stage } = world
  const ids: string[] = []
  while (ids.length < wanted) {
    const mark = world.mark('request', stage.person, board)
    const text = world.words(prng, mark, 200)
    const request_id = uuid_v7(prng, stage.computer.date_ms())
    const told = request_noted(world, { board, request_id, mark })
    const answer = await stage.ask(`/api/whiteboard/event/v2?session=${board}`,
      { json: { kind: 'sketch_notify', request_id, text, include_sketch: false } })
    told(answer)
    if (typeof answer.json?.id !== 'string') break
    ids.push(answer.json.id)
  }
  return ids
}
