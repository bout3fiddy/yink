// Files a page hands to the board: pictures put on a drawing, the small picture of each page, and
// the picture of the whole drawing. What was taken is given back byte for byte.

import { createHash } from 'node:crypto'
import { picture_asset, picture_copy_proper } from '../../../shared/board_picture'
import { page_hashes } from '../../../shared/page_shots'
import { picture_shows, png, png_file } from '../../agents/picture'
import { picture_read } from '../../agents/picture_read'
import { pick } from '../../outside/chance'
import { Canvas } from '../../pen/drawing'
import type { RecordLike } from '../../pen/ledger'
import type { Prng } from '../../prng'
import type { Answer } from '../../world/browser'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { guests_in } from '../people'
import { pen_draws, pen_ready, words_of } from './drawing'
import { dropped_words } from './dropped'
import { all_load } from './readers'

const path_picture = '/api/picture'
const path_shots = '/api/page-shots'
const path_drawing = '/api/drawing.png'
const boards_max = 3
const png_type = { 'content-type': 'image/png' }

// The same file, cut short, with a byte turned, or none at all.
function broken(prng: Prng, bytes: Uint8Array): Uint8Array {
  const how = prng.below(4)
  if (how === 0) return bytes.slice(0, prng.below(bytes.length))
  if (how === 1) return bytes.map((byte, at) => at === 20 ? byte ^ 255 : byte)
  if (how === 2) return Uint8Array.from({ length: 60 }, () => prng.below(256))
  return Buffer.concat([bytes, bytes])
}

const picture_some = (world: World, prng: Prng, edge_max: number, make = png) => {
  const [width, height] = [prng.between(1, edge_max), prng.between(1, edge_max)]
  const whole = make(prng, width, height)
  const odd = !world.calm && prng.chance(0.15)
  return { width, height, odd, bytes: odd ? broken(prng, whole) : whole }
}

type Kept = { hash: string; width: number; height: number; bytes: number }
// With the file itself, where it is a right one.
type Looked = Kept & { readonly file: Uint8Array | null }

const picture_put: Step = {
  name: 'a picture is put on a board', weight: 3, calm: true,
  run: async (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null || pen.guest !== null || pen.store === null) return
    const { board, browser, store } = pen
    const canvas = new Canvas(pen, prng, words_of(world, prng, pen), world.calm)
    if (canvas.pages().length === 0) return
    const { width, height, bytes, odd } = picture_some(world, prng, 300, png_file)
    const answer = await browser.ask(`${path_picture}?session=${board}`, { json: {
      png: Buffer.from(bytes).toString('base64'), ...(prng.chance(0.6) && { page: canvas.page }),
    } })
    world.note(`a picture${odd ? ', broken,' : ''} for ${board}: ${answer.status} ${
      answer.json?.hash?.slice(0, 8) ?? answer.json?.code ?? ''}`)
    if (!odd) world.works('put a picture on a board', answer)
    const kept = answer.json as Kept | null
    if (!answer.ok || kept === null || pen.store !== store || !pen.there) return
    const { hash } = kept
    const asset = picture_asset(board, kept) as unknown as RecordLike
    const shape = canvas.shape('image', {
      w: width, h: height, playing: true, url: '', assetId: `asset:${hash}`, crop: null,
      flipX: false, flipY: false, altText: '',
    })
    await pen_draws(world, pen, 'a picture', { put: [asset, shape], remove: [] })
    await looked_at(world, prng, board, { ...kept, file: odd ? null : bytes })
  },
}

// As every page does that shows the drawing: whole, or a copy no wider than it is drawn.
async function looked_at(world: World, prng: Prng, board: string, picture: Looked): Promise<void> {
  const guests = guests_in(world)
  const browser = guests.length > 0 && prng.chance(0.4) ? pick(prng, guests) : yours(world, prng)
  const width = prng.chance(0.5) ? pick(prng, [64, 128, 256]) : null
  const path = `${path_picture}?session=${board}&hash=${picture.hash}`
  const answer = await browser.ask(width === null ? path : `${path}&w=${width}`)
  if (width === null || picture.file === null) return
  if (picture_copy_proper(picture.width, width)) copy_judged(world, picture, width, answer)
}

// A copy shows on the whole the colours the picture shows, but for what is lost in whole numbers.
function copy_judged(world: World, picture: Looked, width: number, answer: Answer): void {
  // It may be busy, or the picture taken away meanwhile. That it cannot be read is never so.
  if (!answer.ok && answer.status !== 422) return
  const copy = answer.ok ? picture_read(answer.bytes) : null
  const shows = picture_shows(picture.file!)
  const same = copy !== null && copy.width === width &&
    (shows === null || copy.mean.every((one, at) => Math.abs(one - shows[at]!) <= 2))
  if (same) return
  world.finding('files come back as sent', 'a copy shows another picture',
    'A narrower copy of a picture does not show what the picture shows.',
    `${picture.width} by ${picture.height}, asked for ${width} wide: ${answer.status}, ${
      JSON.stringify(copy)}\nit shows ${JSON.stringify(shows)}`)
}

const sent_known = new WeakMap<World, Map<string, Uint8Array[]>>()
// All that was sent to one address, to be kept there.
function sent_to(world: World, path: string): Uint8Array[] {
  const all = sent_known.get(world) ?? new Map<string, Uint8Array[]>()
  sent_known.set(world, all)
  const sent = all.get(path) ?? []
  all.set(path, sent)
  return sent
}

// The page shows its list of pages, and draws those the board has no picture of.
const shots_put: Step = {
  name: 'the pictures of the pages are made', weight: 2, calm: true,
  run: async (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null || pen.guest !== null) return
    const { board, browser } = pen
    const { json } = await browser.ask(`${path_shots}?session=${board}`)
    const fresh = (json?.pages ?? {}) as Record<string, string>
    const records = [...pen.records().values()] as unknown as Parameters<typeof page_hashes>[0]
    for (const [page, hash] of [...page_hashes(records)].slice(0, 3)) {
      if (fresh[page] === hash) continue
      const path = `${path_shots}?session=${board}&page=${page}&hash=${hash}`
      const { bytes, odd } = picture_some(world, prng, 60)
      sent_to(world, path).push(bytes)
      const answer = await browser.ask(path, { method: 'PUT', body: bytes, headers: png_type })
      world.note(`the picture of ${page} on ${board}: ${answer.status}`)
      if (odd) continue
      world.works('keep the picture of a page', answer)
      if (answer.ok) await same_back(world, `${path_shots}?`, path, bytes)
    }
  },
}

// Nobody has it now, when the drawing was changed meanwhile. Two pages may send theirs at once, and
// either is kept, but never one nobody sent.
async function same_back(world: World, what: string, path: string, sent: Uint8Array) {
  const back = await world.stage.ask(path)
  if (back.ok && !sent_to(world, path).some((one) => Buffer.compare(back.bytes, one) === 0)) {
    world.finding('files come back as sent', `not as sent: ${what.replace('?', '')}`,
      `A picture kept at ${what.replace('?', '')} does not come back as it was sent.`,
      `${path}: sent ${sent.length} bytes, back ${back.bytes.length}`)
  }
  world.works(`give back the picture kept at ${what.replace('?', '')}`, back)
}

const drawing_shown: Step = {
  name: 'the picture of a whole drawing is made', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const { sessions } = await boards_list(world.stage)
    if (sessions.length === 0) return
    const board = pick(prng, sessions).id
    const browser = yours(world, prng)
    const status = await browser.ask(`/api/status?session=${board}`)
    const hash = status.json?.document_hash as string | undefined
    const drawing = await browser.ask(`/api/drawing.json?session=${board}`)
    if (hash === undefined || !drawing.text.includes('shape:')) return
    const { bytes, odd, width, height } = picture_some(world, prng, 200)
    const path = `${path_drawing}?session=${board}`
    const bounds = prng.chance(0.7) ? `&bounds=0,0,${width},${height}` : ''
    sent_to(world, path).push(bytes)
    const answer = await browser.ask(`${path}&document_hash=${hash}${bounds}`,
      { method: 'PUT', body: bytes, headers: png_type })
    world.note(`the picture of ${board}: ${answer.status}`)
    if (odd) return
    world.works('keep the picture of a drawing', answer)
    if (world.calm && answer.ok) await same_back(world, path_drawing, path, bytes)
    await browser.ask(`/api/stage-preview.png?session=${board}`)
  },
}

type Shown = { typeName: string; type: string; props: { assetId?: string } }

// Every picture a drawing shows is there, and is the one it is named for.
export async function pictures_check(world: World): Promise<void> {
  const { sessions } = await boards_list(world.stage)
  for (const { id } of sessions.slice(0, boards_max)) {
    const { text } = await world.stage.ask(`/api/drawing.json?session=${id}`)
    if (!text.includes('"image"')) continue
    const shapes = JSON.parse(text) as Shown[]
    const names = new Set(shapes.flatMap(({ type, props }) =>
      type === 'image' && props.assetId ? [props.assetId.slice('asset:'.length)] : []))
    for (const hash of [...names].slice(0, 5)) {
      const path = `${path_picture}?session=${id}&hash=${hash}`
      const whole = await world.stage.ask(path)
      const { ok, bytes, status } = whole
      if (ok && createHash('sha256').update(bytes).digest('hex') === hash) {
        await all_load(world, id, 'a picture', path, whole)
        continue
      }
      world.finding('files come back as sent', `a picture is ${ok ? 'another' : 'gone'}`,
        `A drawing shows a picture that is ${ok ? 'not the one put there' : 'not there'}.`,
        `${hash} on ${id}: ${status}, ${bytes.length} bytes\n${dropped_words(world, hash)}`)
    }
  }
}

export const file_steps: readonly Step[] = [picture_put, shots_put, drawing_shown]
