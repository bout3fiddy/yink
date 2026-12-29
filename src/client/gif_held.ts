// A GIF held for a message. An agent reads pictures, not motion: so what it is given is one frame
// of the GIF, as a picture that says what it is. Of the person's own, this page draws that picture
// and sends it ahead, as the GIF is chosen, and the GIF itself stays on this device, where it
// plays. One from Giphy is known by its id, and the computer draws the picture. Either way the
// message only names it, and goes like words do (formal/GifSent.tla). A page reloaded before the
// message is sent keeps of the person's own only the picture.

import { assert, AssertionError } from '../shared/assert'
import { pictures_count_max, type CropDraft, type CropNamed } from '../shared/chat_crop'
import type { GifGiphy } from '../shared/gif_giphy'
import { gif_heads, gif_length, gif_sheet, head_x_px, label_px } from '../shared/gif_sheet'
import { gif_file, gifs_path, picture_name } from '../shared/gifs'
import {
  gif_moment,
  gif_pictures,
  gif_read,
  pixels_plain,
  pixels_shrunk,
  type Gif,
} from '../shared/gif'
import { page_write, reply_unused } from './page_generation'
import { picture_draft } from './picture_attach'

const still_edge_max = 480
const told_ms = 30_000
// Work done before the page is let breathe.
const breath_ms = 12

export type GifHeld = {
  // It plays from this address for as long as it is held here.
  readonly url: string
  readonly blob: Blob
  readonly seconds: number

  // Its first frame, as a picture of the message's own: for a small copy, and where nothing moves.
  readonly still: CropDraft

  // Whether the computer has the picture sent ahead: a message may then only name it.
  readonly there: Promise<boolean>
}

// By the picture sent in its place. The oldest are let go first.
const held = new Map<string, Map<string, GifHeld>>()
const held_max = 2 * pictures_count_max

export const gif_held = (picture: Pick<CropDraft, 'png' | 'session'>) =>
  held.get(picture.session)?.get(picture.png)

// How a GIF held for a message is shown: where it plays from, its first frame, and what it is
// called. Null for a picture that is no GIF.
export function gif_shown(picture: CropDraft) {
  assert(picture.png.length > 0, 'a picture has its pixels')
  if (picture.giphy) return { url: gif_file(picture.giphy.id, 'tile'), still: picture, size: null }

  const own = gif_held(picture)
  assert(own === undefined || own.seconds > 0, 'a GIF lasts a while')
  return own ? { url: own.url, still: own.still, size: gif_length(own.seconds) } : null
}

// What the message carries for a picture: the name of a GIF the computer has, or else the picture.
// One still on its way there is waited for, as it would only be sent twice.
export async function picture_named(picture: CropDraft): Promise<CropDraft | CropNamed> {
  const { session, giphy, png } = picture
  assert(session.length > 0, 'a picture is of one board')
  if (giphy) return { session, giphy }

  const there = await gif_held(picture)?.there
  assert(there === undefined || typeof there === 'boolean', 'it is there or not')
  return there ? { session, held: picture_name(png) } : picture
}

// Tells the computer of a GIF chosen, before the message that names it.
async function told(body: object): Promise<boolean> {
  assert(Object.keys(body).length > 0, 'something is told')
  try {
    const response = await page_write(`${gifs_path}/held`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(told_ms),
    })
    reply_unused(response)
    assert(response.status > 0, 'it was answered')
    return response.ok
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return false
  }
}

function canvas_of(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  return context && { canvas, context }
}

const png_of = (canvas: HTMLCanvasElement) =>
  new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))

const breath = () => new Promise<void>((done) => setTimeout(done, 0))

// The frame its agent is given and the first, with the page free to breathe on the way.
async function moments_drawn(
  gif: Gif, each: (pixels: Uint8ClampedArray, first: boolean) => Promise<void>,
): Promise<void> {
  let rested = performance.now()
  let drawn = 0

  for (const { at_ms, pixels } of gif_pictures(gif, [0, gif_moment(gif)])) {
    if (pixels !== null) {
      await each(pixels, at_ms === 0)
      drawn += 1
    }

    if (performance.now() - rested > breath_ms) {
      await breath()
      rested = performance.now()
    }
  }

  assert(drawn === 2, 'both are drawn')
}

// Its first frame, on a canvas of its own. It is made small from its pixels and never by way of a
// shared canvas: WebKit draws one canvas onto another late, and showed there the frame put on it
// since.
async function still_blob(gif: Gif, pixels: Uint8ClampedArray): Promise<Blob | null> {
  assert(pixels.length > 0, 'a frame has its pixels')
  const scale = Math.min(1, still_edge_max / Math.max(gif.width, gif.height))
  const width = Math.max(1, Math.round(gif.width * scale))
  const height = Math.max(1, Math.round(gif.height * scale))
  const made = canvas_of(width, height)

  if (made === null) return null

  const small = pixels_shrunk(pixels, gif, { width, height })
  assert(small.length === 4 * width * height, 'every pixel is there')
  made.context.putImageData(new ImageData(small, width, height), 0, 0)
  const blob = await png_of(made.canvas)
  made.canvas.width = made.canvas.height = 0
  return blob
}

// The picture its agent is given of a GIF, and the still this device shows of it.
async function gif_drawn(
  gif: Gif, session: string,
): Promise<{ picture: CropDraft; still: CropDraft } | null> {
  const { width, height, frame } = gif_sheet(gif.width, gif.height)
  const sheet = canvas_of(width, height)

  if (sheet === null) return null

  const { canvas, context } = sheet
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#1c1b18'
  context.font = '600 14px ui-sans-serif, system-ui, sans-serif'
  context.textBaseline = 'middle'
  gif_heads(gif.ms).forEach((line, at) =>
    context.fillText(line, head_x_px, (at + 0.5) * label_px + 2, width - 2 * head_x_px))
  let first: Blob | null = null
  await moments_drawn(gif, async (pixels, is_first) => {
    if (is_first) {
      first = await still_blob(gif, pixels)
      return
    }

    const small = pixels_plain(pixels_shrunk(pixels, gif, frame))
    context.putImageData(new ImageData(small, frame.width, frame.height), frame.x, frame.y)
  })
  const blob = await png_of(canvas)
  canvas.width = canvas.height = 0

  if (blob === null || first === null) return null

  const [picture, still] = await Promise.all([blob, first].map((one) =>
    picture_draft(one, session)))
  assert(picture!.session === session && still!.session === session, 'both are of its board')
  return { picture: picture!, still: still! }
}

// The picture a message carries for this GIF, which is held here from now on; null for one that
// does not move, or that cannot be read frame by frame, which goes as the picture it shows.
export async function gif_draft(file: Blob, session: string): Promise<CropDraft | null> {
  const gif = gif_read(new Uint8Array(await file.arrayBuffer()))

  if (gif === null || gif.frames.length < 2) return null

  const drawn = await gif_drawn(gif, session)

  if (drawn === null) return null

  const { picture, still } = drawn
  const blob = new Blob([file], { type: 'image/gif' })
  const board = held.get(session) ?? new Map<string, GifHeld>()

  held.set(session, board)
  const before = board.get(picture.png)

  if (before !== undefined) URL.revokeObjectURL(before.url)

  board.delete(picture.png)
  board.set(picture.png, {
    url: URL.createObjectURL(blob),
    blob,
    seconds: gif.ms / 1000,
    still,
    there: told({ sheet: picture }),
  })

  for (const [key, old] of [...board].slice(0, -held_max)) {
    URL.revokeObjectURL(old.url)
    board.delete(key)
  }

  assert(board.has(picture.png), 'the newest is held')
  assert(board.size <= held_max, 'only the newest are held')
  return picture
}

// The picture a message holds for a GIF pressed in the search: the frame showing on this page
// now, so it is in the message at once, with nothing fetched. The computer starts on it meanwhile.
export async function gif_found(
  image: HTMLImageElement, session: string, giphy: GifGiphy,
): Promise<CropDraft | null> {
  try {
    await image.decode()
  } catch {
    return null
  }

  const { naturalWidth: width, naturalHeight: height } = image
  assert(width > 0 && height > 0, 'a picture decoded has a size')
  const drawn = canvas_of(width, height)

  if (drawn === null) return null

  drawn.context.drawImage(image, 0, 0)
  const blob = await png_of(drawn.canvas)
  drawn.canvas.width = drawn.canvas.height = 0

  if (blob === null) return null

  void told({ giphy })
  const draft = await picture_draft(blob, session)
  assert(draft.session === session, 'it is of the board it was chosen on')
  return { ...draft, giphy }
}
