// Talk along with drawing, as a page sends it while it is recorded (`src/client/talk_take.ts`): the
// sound of each phrase in pieces, a second or so each, with the shapes drawn meanwhile.

import type { LassoStroke, Piece } from '../../../shared/take'
// The commands of agents name each other: the list of all of them is read first.
import '../../agents/commands'
import { uuid_v7 } from '../../agents/commands_canvas'
import { pick } from '../../outside/chance'
import type { Pen } from '../../pen/pen'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { whiteboard } from '../agents/life'
import { boards_list } from '../boards'
import { pen_ready } from './drawing'
import { spoken } from './talk'
import type { Rule } from './watch'

type Take = { board: string; id: string; phrases: string[][]; discarded: boolean }
const takes_known = new WeakMap<World, Take[]>()
export const takes_of = (world: World): Take[] => {
  const known = takes_known.get(world) ?? []
  takes_known.set(world, known)
  return known
}
// A board keeps its newest takes, so many of them.
export const takes_kept = 8
// All that were begun on each board, whoever sent them.
const begun = new WeakMap<World, Map<string, Set<string>>>()

export const take_rules: readonly Rule[] = [{
  path: `${whiteboard}take/piece`,
  sets: (world, { json, url }) => {
    if (typeof json.take !== 'string') return []
    const board = url.searchParams.get('session') ?? 'default'
    const boards = begun.get(world) ?? new Map<string, Set<string>>()
    begun.set(world, boards)
    boards.set(board, (boards.get(board) ?? new Set()).add(json.take))
    return []
  },
}]

// The strokes a phrase was drawn with, and which of its shapes each of them crossed.
function strokes(prng: Prng, count: number): LassoStroke[] {
  return Array.from({ length: prng.between(1, 4) }, () => {
    const hits = Array.from({ length: count }, (_, at) => at).filter(() => prng.chance(0.4))
    return {
      points: Array.from({ length: prng.between(1, 16) }, () =>
        [prng.between(-900, 900), prng.between(-900, 900)] as const),
      hits, crossed: prng.between(0, hits.length),
    }
  })
}

// The pieces of one phrase: each says all that is known of it by then.
function pieces_of(
  world: World, prng: Prng, pen: Pen, about: Pick<Piece, 'take' | 'page' | 'phrase'>,
  { ids, start_ms }: { ids: readonly string[]; start_ms: number },
): Piece[] {
  const count = prng.between(1, 5)
  // Some phrases are drawn without a word.
  const silent = prng.chance(0.15)
  const lasso = ids.length > 0 && prng.chance(0.4) ? strokes(prng, ids.length) : undefined
  let end_ms = start_ms
  return Array.from({ length: count }, (_, piece) => {
    end_ms += prng.between(500, 1400)
    const last = piece === count - 1
    const drawn = last ? ids : ids.slice(0, Math.ceil(ids.length * piece / count))
    // The last often holds no more sound.
    const quiet = silent || (last && piece > 0 && prng.chance(0.5))
    const sound = quiet ? '' : spoken(world, prng, pen.browser, pen.board,
      { first: piece === 0, most: 1500 }).toString('base64')
    return {
      ...about, piece, start_ms, end_ms, ids: drawn, closed: last, audio: sound,
      drawn_ms: drawn.map(() => [start_ms, prng.between(start_ms, end_ms)] as const),
      ...(last && lasso !== undefined && { lasso }),
    }
  })
}

const take_made: Step = {
  name: 'somebody talks while drawing', weight: 2, calm: true,
  run: async (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen !== null && pen.guest === null) await talk_drawn(world, prng, pen)
  },
}

export async function talk_drawn(world: World, prng: Prng, pen: Pen): Promise<Take | null> {
  const { board, browser } = pen
  const page = [...pen.records().values()].find(({ typeName }) => typeName === 'page')?.id
  if (page === undefined) return null
  const shapes = [...pen.records().keys()].filter((id) => /^shape:[\w.-]{1,128}$/.test(id))
  const take: Take = { board, id: uuid_v7(prng, browser.computer.date_ms()), phrases: [],
    discarded: false }
  let start_ms = 0
  let going = true
  for (let left = prng.between(1, 4); left > 0 && going; left -= 1) {
    const ids = [...new Set(Array.from({ length: Math.min(shapes.length, prng.below(4)) },
      () => pick(prng, shapes)))].sort()
    const about = { take: take.id, page, phrase: take.phrases.length + 1 }
    for (const piece of pieces_of(world, prng, pen, about, { ids, start_ms })) {
      going = await piece_sent(world, prng, pen, piece)
      if (!going) break
      start_ms = piece.end_ms
      await settled(world, prng.between(300, 1200))
    }
    if (going) take.phrases.push(ids)
  }
  takes_of(world).push(take)
  take.discarded = prng.chance(0.15)
  const { server } = world
  const stopped = await browser.ask(`${whiteboard}take/stop?session=${board}`, { json:
    { take: take.id, ...(take.discarded ? { discard: true } : { length_ms: start_ms }) } })
  world.note(`talk along with drawing on ${board}: ${take.phrases.length} phrases, ${
    stopped.status}`)
  const same = server === world.server && world.serving()
  if (take.phrases.length > 0 && same) world.works('end talk along with drawing', stopped)
  await browser.ask(`${whiteboard}take/now?session=${board}`)
  return take.discarded || take.phrases.length === 0 ? null : take
}

// A page sends a piece again when no answer came, as it does not know whether it is kept.
async function piece_sent(world: World, prng: Prng, pen: Pen, piece: Piece): Promise<boolean> {
  const send = () => pen.browser.ask(`${whiteboard}take/piece?session=${pen.board}`,
    { json: piece })
  const { server } = world
  let answer = await send()
  if ((!answer.ok && answer.status === 0) || prng.chance(0.05)) answer = await send()
  // The board may have been started again meanwhile.
  const same = world.server === server && world.serving()
  if (same) world.works('send talk along with drawing', answer)
  return answer.ok
}

// What was said with the drawing is there, phrase by phrase, while it is among the newest.
export async function takes_check(world: World): Promise<void> {
  const { sessions } = await boards_list(world.stage)
  const all = takes_of(world)
  for (const { id: board } of sessions) {
    const newest_ids = [...begun.get(world)?.get(board) ?? []].slice(-takes_kept)
    const newest = all.filter((take) => take.board === board && newest_ids.includes(take.id))
    for (const { id, phrases, discarded } of newest) {
      if (discarded || phrases.length === 0) continue
      const { ok, status, json } = await world.stage.ask(
        `${whiteboard}take/view?session=${board}&take=${id}`)
      const kept = ((json?.phrases ?? []) as { ids: string[] }[]).map(({ ids }) => ids)
      if (ok && Bun.deepEquals(kept.slice(0, phrases.length), phrases)) continue
      if (status !== 404 && !ok) continue
      world.finding('what was saved stays saved', `take: ${ok ? 'phrases differ' : 'is gone'}`,
        'What somebody said while drawing is not kept as it was said.',
        `${id} on ${board}\nsent ${JSON.stringify(phrases)}\nis ${JSON.stringify(kept)}`)
    }
  }
}

export const take_steps: readonly Step[] = [take_made]
