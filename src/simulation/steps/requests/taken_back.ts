// An agent's change to a drawing taken back by the person, and done again: the two arrows of the
// canvas, when what an agent drew is the newest there (`src/client/native_history.ts`).

import { board_query } from '../../../shared/board_session'
import {
  native_marker_read, native_route_revert, native_trail_read, type NativeMarker,
} from '../../../shared/native_scene'
import { whiteboard_path } from '../../../shared/whiteboard'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import type { Prng } from '../../prng'
import type { Answer } from '../../world/browser'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { command_runs } from '../agents/terminal'
import { yours } from '../boards'
import { agent_some } from './agents_draw'
import { pen_open, pens_of } from './drawing'
import { revisions } from './revisions'

const document_id = 'document:document'
// A page waits this long for the change to arrive, and says then that it did not.
const arrives_ms_max = 10_000
const opens_ms_max = 30_000

type Arrow = 'undo' | 'redo'
type Seen = { readonly newest: NativeMarker; readonly next: Readonly<Record<Arrow, number | null>> }

// What each arrow takes back next, from the changes by agents the drawing names.
function seen_in(pen: Pen): Seen | null {
  const meta = pen.records().get(document_id)?.meta
  const newest = native_marker_read(meta)
  if (newest === null) return null
  const [undos, redos]: [number[], number[]] = [[], []]
  for (const { sequence, reverts } of native_trail_read(meta, newest) ?? [newest]) {
    if (reverts === null) {
      undos.push(sequence)
      redos.length = 0
    } else if (undos.at(-1) === reverts) {
      undos.pop()
      redos.push(sequence)
    } else if (redos.at(-1) === reverts) {
      redos.pop()
      undos.push(sequence)
    }
  }
  return { newest, next: { undo: undos.at(-1) ?? null, redo: redos.at(-1) ?? null } }
}

async function pressed(world: World, pen: Pen, arrow: Arrow): Promise<Answer | null> {
  const seen = seen_in(pen)
  const sequence = seen?.next[arrow] ?? null
  if (seen === null || sequence === null) return null
  const before = pen.records()
  const got = await pen.browser.ask(
    `${whiteboard_path}${native_route_revert}?${board_query(pen.board)}`,
    { json: { sequence, seen: seen.newest.sequence } })
  world.note(`${pen.name}: ${arrow} of ${sequence} on ${pen.board}: ${got.status} ${
    got.json?.code ?? got.json?.sequence}`)
  if (!got.ok) return got
  const made = seen.newest.sequence + 1
  const there = () => (seen_in(pen)?.newest.sequence ?? 0) >= made
  await waited(world, () => there() || !pen.there, arrives_ms_max)
  const newest = pen.there ? seen_in(pen)?.newest : undefined
  if (newest?.sequence === made) {
    world.comparison('revert target')
    if (newest.reverts !== sequence) {
      world.finding('what was drawn stays as drawn', 'a page took back another revision',
        'Undo or Redo on a page took back a different revision than the one requested.',
        `${pen.board} expected ${sequence}, saw ${JSON.stringify(newest)}`)
    }
    revisions(world).page(world, pen.board, made, before, pen.records(), (id) =>
      pen.ledger.known(id) || (!world.calm && world.boards_paged.has(pen.board)))
  }
  if (world.calm && !there() && pen.there) {
    world.finding('every page shows one drawing', 'a change taken back does not arrive',
      'A page took back what an agent drew, was told that it is done, and does not show it.',
      `${pen.name} on ${pen.board}: ${JSON.stringify(got.json)}\n${pen.why()}`)
  }
  return got
}

const drawing_of = (pen: Pen): Map<string, RecordLike> =>
  new Map([...pen.records()].filter(([id]) => id !== document_id))

// Other agents may put something new there meanwhile.
function same_check(
  world: World, pen: Pen, before: Map<string, RecordLike>, answers: readonly Answer[],
): void {
  const now = drawing_of(pen)
  const named = answers.flatMap(({ json }) => Object.keys(json?.hashes ?? {}))
  const ids = new Set([...before.keys(), ...named])
  if (ids.size > 0) world.comparison('Undo and Redo')
  const id = [...ids].find((one) => !Bun.deepEquals(before.get(one), now.get(one)))
  if (id === undefined) return
  world.finding('what was drawn stays as drawn', 'done again is not as it was',
    'What an agent drew was taken back and done again, and the drawing is another one.',
    `${id} on ${pen.board}\nwas ${JSON.stringify(before.get(id))}\nis ${
      JSON.stringify(now.get(id))}`)
}

async function page_on(world: World, prng: Prng, board: string): Promise<Pen | null> {
  const open = pens_of(world).there()
    .find((pen) => pen.board === board && pen.guest === null && pen.settled)
  const pen = open ?? await pen_open(world, yours(world, prng), board)
  if (pen === null) return null
  pen.touch()
  await waited(world, () => pen.settled || !pen.there, opens_ms_max)
  return pen.there && pen.settled ? pen : null
}

const taken_back: Step = {
  name: 'what an agent drew is taken back', weight: 2, calm: true,
  run: async (world, prng) => {
    const agent = await agent_some(world, prng)
    const pen = agent === null ? null : await page_on(world, prng, agent.board)
    if (agent === null || pen === null) return
    if (seen_in(pen)?.next.undo == null || prng.chance(0.5)) {
      await command_runs(world, prng, agent.board, agent, 'whiteboard-edit')
      await settled(world, prng.between(20, 1000))
    }
    if (!world.calm) {
      // Several times in a row, as fast as the page lets one.
      for (let left = prng.between(1, 5); left > 0 && pen.there; left -= 1) {
        await pressed(world, pen, prng.chance(0.65) ? 'undo' : 'redo')
      }
      return
    }
    const from = seen_in(pen)?.newest.sequence ?? 0
    const before = drawing_of(pen)
    // What somebody changed since stays, and the page says so.
    const undo = await pressed(world, pen, 'undo')
    if (undo === null || !undo.ok) return
    const redo = await pressed(world, pen, 'redo')
    // Agents go on meanwhile.
    const made = (seen_in(pen)?.newest.sequence ?? 0) - from
    if (redo === null || made !== (redo.ok ? 2 : 1)) return
    world.works('do again what was taken back', redo)
    if (redo.ok) same_check(world, pen, before, [undo, redo])
  },
}

export const taken_back_steps: readonly Step[] = [taken_back]
