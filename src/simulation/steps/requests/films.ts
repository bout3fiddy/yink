// Films and documents that stand on a board. A page plays a film by asking for parts of it, as
// browsers do, and saves a document whole. What it gets is what was put there, to the byte, for
// as long as the board shows it.

import { createHash } from 'node:crypto'
import { path_pdf, pdf_hash } from '../../../shared/artifact'
import { canvas_video_hash, path_canvas_video } from '../../../shared/canvas_video'
import { shape_is_guest } from '../../../shared/multiplayer'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Answer, Browser } from '../../world/browser'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { guests_in } from '../people'
import { dropped_words } from './dropped'
import { all_load } from './readers'

const right = 'files come back as sent'
const boards_max = 4
const films_max = 6

type Shape = { readonly type: string; readonly props?: Record<string, unknown>
  readonly meta?: Record<string, unknown> }
type Film = { readonly kind: 'film' | 'document'; readonly hash: string; readonly path: string }

// Those a board shows. One that a guest names is not shown as theirs.
async function films_of(browser: Browser, board: string): Promise<Film[]> {
  const { text } = await browser.ask(`/api/drawing.json?session=${board}`)
  if (!text.startsWith('[')) return []
  const at = (path: string, hash: string) => `${path}?session=${board}&hash=${hash}`
  const all = (JSON.parse(text) as Shape[])
    .filter((shape) => !shape_is_guest(shape))
  const films = all.flatMap((shape): Film[] => {
    const [film, document] = [canvas_video_hash(shape), pdf_hash(shape)]
    return [
      ...(film === null ? [] : [{ kind: 'film' as const, hash: film,
        path: at(path_canvas_video, film) }]),
      ...(document === null ? [] : [{ kind: 'document' as const, hash: document,
        path: at(path_pdf, document) }]),
    ]
  })
  return films.slice(0, films_max)
}

const hash_of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function whole_look(world: World, { kind, hash }: Film, board: string, got: Answer): boolean {
  if (got.ok && hash_of(got.bytes) === hash) return true
  world.finding(right, `a ${kind} is ${got.ok ? 'another' : 'gone'}`,
    `A board shows a ${kind} that is ${got.ok ? 'not the one put there' : 'not there'}.`,
    `${hash} on ${board}: ${got.status}, ${got.bytes.length} bytes\n${dropped_words(world, hash)}`)
  return false
}

// The parts browsers ask for: the first two bytes, all from a place on, one in the middle, the end.
function parts_some(prng: Prng, size: number): { range: string; from: number; to: number }[] {
  const from = prng.below(size)
  const to = prng.between(from, size - 1)
  const last = prng.between(1, size)
  return [
    { range: 'bytes=0-1', from: 0, to: Math.min(1, size - 1) },
    { range: 'bytes=0-', from: 0, to: size - 1 },
    { range: `bytes=${from}-`, from, to: size - 1 },
    { range: `bytes=${from}-${to}`, from, to },
    { range: `bytes=${from}-${size + 5000}`, from, to: size - 1 },
    { range: `bytes=-${last}`, from: size - last, to: size - 1 },
  ]
}

async function part_look(
  world: World, prng: Prng, browser: Browser, film: Film, whole: Uint8Array,
) {
  const { range, from, to } = pick(prng, parts_some(prng, whole.length))
  const got = await browser.ask(film.path, { headers: { range } })
  if (!got.ok) return
  // The whole of it is a right answer to a part that was asked for, too.
  const expected = got.status === 206 ? whole.subarray(from, to + 1) : whole
  const said = got.headers.get('content-range')
  const named = got.status !== 206 || said === `bytes ${from}-${to}/${whole.length}`
  if (named && Buffer.compare(got.bytes, expected) === 0) return
  world.finding(right, 'a part of a film is another',
    'A part of a film is not the part that was asked for.',
    `${range} of ${whole.length} bytes: ${got.status}, ${said}, ${got.bytes.length} bytes`)
}

const played: Step = {
  name: 'a film on a board is played', weight: 2,
  run: async (world, prng) => {
    const guests = guests_in(world)
    const browser = guests.length > 0 && prng.chance(0.4) ? pick(prng, guests) : yours(world, prng)
    const { sessions } = await boards_list(world.stage)
    const own = browser.person.rights.at(-1)?.board
    const boards = sessions.map(({ id }) => id)
      .filter((id) => browser.person.kind === 'you' || id === own)
    for (const board of boards.slice(0, boards_max)) {
      const films = await films_of(world.stage, board)
      if (films.length === 0) continue
      const film = pick(prng, films)
      const whole = await browser.ask(film.path)
      world.note(`${browser.person.name} opens a ${film.kind} on ${board}: ${whole.status}`)
      // It may be taken off the board meanwhile, or the guest's time end.
      if (whole.ok && whole.bytes.length > 0 && whole_look(world, film, board, whole)) {
        await part_look(world, prng, browser, film, whole.bytes)
      }
      return
    }
  },
}

export async function films_check(world: World): Promise<void> {
  const { sessions } = await boards_list(world.stage)
  for (const { id } of sessions.slice(0, boards_max)) {
    for (const film of await films_of(world.stage, id)) {
      const whole = await world.stage.ask(film.path)
      if (!whole_look(world, film, id, whole)) continue
      await all_load(world, id, `a ${film.kind}`, film.path, whole)
    }
  }
}

export const film_steps: readonly Step[] = [played]
