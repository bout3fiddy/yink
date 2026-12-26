// What goes along with the words a person writes: a video, and from a board that is open on their
// screen the shapes chosen there, or what they said while they drew.

import { document_hash } from '../../../shared/document_hash'
import { takes_text } from '../../../shared/take'
import type { Request } from '../../agents/ledger'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { World } from '../../world/world'
import { pens_of } from '../requests/drawing'
import { video_ahead } from '../requests/talk'
import { takes_kept, takes_of, talk_drawn } from '../requests/takes'

const selection_most = 11 * 1024

type Along = {
  // The page it is sent from.
  readonly browser: Browser
  // The words as they are sent.
  readonly text: (words: string) => string
  readonly json: Record<string, unknown>
  readonly noted: Pick<Request, 'shapes' | 'take' | 'video'>
}

// The page of the board that is open where the words are written, which may be told with them.
export function page_shown(world: World, prng: Prng, board: string): string | null {
  const pen = pens_of(world).there().find((one) => one.board === board && one.guest === null &&
    one.store !== null && one.settled)
  if (prng.chance(0.4)) return null
  return pen === undefined ? prng.chance(0.5) ? 'page:page' : null
    : pen.records().has(pen.shown ?? '') ? pen.shown : null
}

// Null when only words are sent.
export async function along_with(
  world: World, prng: Prng, by: Browser, board: string,
): Promise<Along | null> {
  if (prng.chance(0.5)) return null
  if (prng.chance(0.15)) {
    const { body, video } = await video_ahead(world, prng, by, board)
    return video === undefined ? null : {
      browser: by, text: (words) => words, noted: { video: body },
      json: { video: { session: board, ...video } },
    }
  }
  const pen = pens_of(world).there().find((one) => one.board === board && one.guest === null &&
    one.store !== null && one.settled)
  if (pen === undefined) return null
  const { browser } = pen
  if (prng.chance(0.5)) {
    const held = takes_of(world).filter((one) =>
      one.board === board && !one.discarded && one.phrases.length > 0).slice(-takes_kept)
    const take = held.length > 0 && prng.chance(0.4) ? pick(prng, held)
      : await talk_drawn(world, prng, pen)
    if (take === null || take.discarded || take.phrases.length === 0) return null
    return { browser, text: (words) => takes_text([take.id], words), json: {}, noted: { take } }
  }
  const all = [...pen.records().values()].filter(({ typeName }) => typeName === 'shape')
  if (all.length === 0) return null
  const from = prng.below(all.length)
  let shapes = all.slice(from, from + prng.between(1, 4))
  // So much goes with a request at most, which the page says before it is sent.
  while (JSON.stringify(shapes).length > selection_most) shapes = shapes.slice(0, -1)
  if (shapes.length === 0) return null
  return {
    browser, text: (words) => words, noted: { shapes },
    json: { selection: {
      session: board, ids: shapes.map(({ id }) => id), hash: document_hash(shapes),
    } },
  }
}
