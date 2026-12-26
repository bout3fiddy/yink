// Sketches on a drawing that one can play with. Some may move shapes: the page shows the move
// first, and the person confirms it. Then the page asks the board to make it, by what it was
// shown of the drawing (`src/client/sketch_run.ts`).

import { document_hash } from '../../../shared/document_hash'
import { sketch_read, type Sketch } from '../../../shared/living_sketch'
import { shape_is_guest } from '../../../shared/multiplayer'
import { pick } from '../../outside/chance'
import { Canvas } from '../../pen/drawing'
import { kind_records } from '../../pen/kinds'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import type { Prng } from '../../prng'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { pen_draws, pen_ready, words_of } from './drawing'

const path_sketches = '/api/sketches'
const shown_ms_max = 10_000

type Records = ReadonlyMap<string, RecordLike>
type Playable = { readonly owner: RecordLike; readonly sketch: Sketch; readonly revision: string }
type Move = { id: string; x?: number; y?: number; rotation?: number }

// All a sketch was shown of the drawing, or null when it cannot be played with: a part is gone,
// locked, a guest's, or on another page.
function inputs(records: Records, owner: RecordLike, sketch: Sketch): RecordLike[] | null {
  const all = new Map<string, RecordLike>()
  const pages = new Set<string>()
  for (const id of [owner.id, ...sketch.roles.keys()]) {
    const part = records.get(id)
    let at = part
    for (let depth = 0; depth < records.size && at?.typeName === 'shape'; depth += 1) {
      if (at.isLocked === true || shape_is_guest(at)) return null
      all.set(at.id, at)
      at = records.get(String(at.parentId))
    }
    if (part === undefined || at?.typeName !== 'page') return null
    pages.add(at.id)
    if (part.type !== 'arrow' || id === owner.id) continue
    for (const one of records.values()) {
      if (one.typeName === 'binding' && one.fromId === id) all.set(one.id, one)
    }
  }
  return pages.size === 1 ? [...all.values()] : null
}

// The sketches of a drawing that may move something.
function playable(records: Records): Playable[] {
  return [...records.values()].flatMap((owner) => {
    const sketch = owner.typeName === 'shape' ? sketch_read(owner.meta) : null
    if (sketch === null || sketch.writable.size === 0 || sketch.roles.has(owner.id)) return []
    const given = inputs(records, owner, sketch)
    return given === null ? [] : [{ owner, sketch, revision: document_hash(given) }]
  })
}

function moves_some(prng: Prng, sketch: Sketch): Move[] {
  const own = [...sketch.roles].filter(([, role]) => sketch.writable.has(role))
  return own.slice(0, prng.between(1, own.length)).map(([id]) => {
    const all = { x: prng.between(-2000, 2000) / 4, y: prng.between(-2000, 2000) / 4,
      rotation: prng.below(60) / 10 }
    const names = pick(prng, [['x'], ['x', 'y'], ['rotation'], ['x', 'y', 'rotation']] as const)
    return { id, ...Object.fromEntries(names.map((name) => [name, all[name]])) }
  })
}

const moved = (records: Records, moves: readonly Move[]) =>
  moves.every((move) => Object.entries(move).every(([name, value]) =>
    records.get(move.id)?.[name] === value))

// Whoever has the board open sees a move that was made, until somebody changes it again.
async function move_shown(world: World, pen: Pen, moves: readonly Move[]): Promise<void> {
  await waited(world, () => moved(pen.records(), moves), shown_ms_max)
  const now = pen.records()
  world.works('see what a sketch moved', { ok: moved(now, moves), status: 0,
    text: moves.map((move) => `${JSON.stringify(move)} is ${
      JSON.stringify(now.get(move.id))}`).join('\n').slice(0, 1500) })
}

const played: Step = {
  name: 'a sketch moves what it may', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null || pen.guest !== null) return
    const canvas = new Canvas(pen, prng, words_of(world, prng, pen), world.calm)
    if (canvas.pages().length === 0) return
    // Not every sketch moves something.
    for (let left = 3; left > 0 && playable(pen.records()).length === 0; left -= 1) {
      const put = kind_records(canvas, prng.between(-500, 500), prng.between(-500, 500), 'sketch')
      await pen_draws(world, pen, 'a sketch', { put, remove: [] })
      await waited(world, () => pen.settled, shown_ms_max)
    }
    const all = playable(pen.records())
    if (all.length === 0) return
    const { owner, sketch, revision } = pick(prng, all)
    const moves = moves_some(prng, sketch)
    // The person looks at it before they confirm it, and somebody else may draw meanwhile.
    if (!world.calm) await settled(world, prng.between(0, 5000))
    const { board, browser } = pen
    const same = () => playable(pen.records()).some((one) =>
      one.owner.id === owner.id && one.revision === revision)
    if (!pen.there || !same()) return
    const answer = await browser.ask(`${path_sketches}?session=${board}`,
      { json: { id: owner.id, revision, edit: { update: moves } } })
    world.note(`a sketch moves ${moves.length} on ${board}: ${answer.status} ${
      answer.json?.code ?? ''}`)
    world.works('confirm what a sketch moves', answer)
    if (world.calm && answer.ok) await move_shown(world, pen, moves)
  },
}

export const sketch_steps: readonly Step[] = [played]
