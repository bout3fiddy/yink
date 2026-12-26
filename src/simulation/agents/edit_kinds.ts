// What an agent adds to a board beside plain shapes: Yink's own kinds, as its help tells of them,
// and pictures, films and documents, which it hands the board first.

import { pick } from '../outside/chance'
import { document_pdf, film } from '../pen/files'
import { kind_make, kind_some, type Made } from '../pen/kinds'
import { bind, said, type Given, type Json } from './commands'
import type { Scene } from './commands_canvas'
import { file_put } from './file_put'
import { png_file } from './picture'

export type Controls = { base_hash: string; controls: NonNullable<Made['controls']> }
export type Added = { adds: Json[]; view_controls?: Controls }

// A picture, a film or a document in a file, right in itself.
export function kind_file(given: Given): string {
  const { prng } = given
  const salt = prng.below(1e6)
  const size = { width: prng.between(16, 400), height: prng.between(16, 400) }
  const seconds = prng.between(1, 90)
  return pick(prng, [
    () => file_put(given, `drawn-${salt}.png`, png_file(prng, size.width, size.height)),
    () => file_put(given, `film-${salt}.mp4`, film({ ...size, seconds }, salt)),
    () => file_put(given, `film-${salt}.mov`, film({ ...size, seconds: 5 }, salt, 'qt  ')),
    () => file_put(given, `letter-${salt}.pdf`, document_pdf(salt)),
  ])()
}

export async function kind_added(given: Given, scene: Scene, page: string): Promise<Added | null> {
  const { prng, board } = given
  // Most often where a page that is opened looks first.
  const far = pick(prng, [300, 300, 1500])
  const x = prng.between(-far, far) + 300
  const y = prng.between(-far, far) + 300
  if (prng.chance(0.3)) {
    const kept = await given.ask(['whiteboard-picture', ...bind(given), '--file', kind_file(given),
      '--page', page, '--json'])
    const shape = kept?.shape as Json | undefined
    return shape === undefined ? null
      : { adds: [{ ...shape, id: 'shape:new-file', index: undefined, x, y }] }
  }
  const { base_hash, controls } = scene.view_controls ?? { base_hash: '', controls: [] }
  const id = (name: string) => `shape:new-own-${name}`
  const words = (length_max: number) => said(given, 'shape', length_max, board).text
  const made = kind_make({ prng, id, words, controls }, kind_some(given.world.seed, prng))
  const adds = made.shapes.map(({ name, inside, ...shape }) => ({
    ...shape, id: id(name), parentId: inside === undefined ? page : id(inside),
    ...(inside === undefined && { x: x + shape.x, y: y + shape.y }),
  }))
  const fresh = made.controls !== undefined && controls.length === 0
  return { adds, ...(fresh && { view_controls: { base_hash, controls: made.controls! } }) }
}
