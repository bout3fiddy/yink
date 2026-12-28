// A GIF held for a message. An agent reads pictures, not motion: so what it is given is one picture
// of the GIF's frames, in order, each with the moment it comes. Of the person's own, this page
// draws that picture and sends it ahead, as the GIF is chosen, and the GIF itself stays on this
// device, where it plays. One from Giphy is known by its id, and the computer draws the picture.
// Either way the message only names it, and goes like words do (formal/GifSent.tla). A page
// reloaded before the message is sent keeps of the person's own only the picture.

import { assert, AssertionError } from '../shared/assert'
import { pictures_count_max, type CropDraft, type CropNamed } from '../shared/chat_crop'
import type { GifGiphy } from '../shared/gif_giphy'
import {
  gap_px, gif_heads, gif_label, gif_length, gif_sheet, label_px, type Cell,
} from '../shared/gif_sheet'
import {
  gif_file, gif_frames_seen_max, gif_sent_edge_max, gifs_path, picture_name,
} from '../shared/gifs'
import {
  gif_bytes_max, gif_moments, gif_pictures, gif_read, pixels_shrunk, type Gif,
} from '../shared/gif'
import { page_write, reply_unused } from './page_generation'
import { picture_draft } from './picture_attach'

const still_edge_max = 480
const strip_edge_px = 160
const strip_count_max = 9
const told_ms = 30_000
const whole_ms = 30_000

// Work done before the page is let breathe.
const breath_ms = 12

export type GifFrame = { blob: Blob; at_ms: number }
export type GifHeld = {
  // It plays from this address for as long as it is held here.
  readonly url: string
  readonly blob: Blob
  readonly seconds: number

  // Its first frame, as a picture of the message's own: for a small copy, and where nothing moves.
  readonly still: CropDraft
  readonly frames: readonly GifFrame[]

  // Whether the computer has the picture sent ahead: a message may then only name it.
  readonly there: Promise<boolean>
}

// By the picture sent in its place. The oldest are let go first.
const held = new Map<string, GifHeld>()
const held_max = 2 * pictures_count_max

export const gif_held = (picture: Pick<CropDraft, 'png'>) => held.get(picture.png)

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
    const response = await page_write(`${gifs_path}/words`, {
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

// The moments chosen of a GIF, one at a time, with the page free to breathe between.
async function moments_each(
  gif: Gif, count: number, each: (pixels: Uint8ClampedArray, at_ms: number) => Promise<void>,
): Promise<void> {
  const chosen = gif_moments(gif, count)
  let rested = performance.now()
  let drawn = 0

  for (const { at_ms, pixels } of gif_pictures(gif, chosen)) {
    if (pixels !== null) {
      await each(pixels, at_ms)
      drawn += 1
    }

    if (performance.now() - rested > breath_ms) {
      await breath()
      rested = performance.now()
    }
  }

  assert(drawn === chosen.length, 'every moment chosen is drawn')
  assert(drawn > 0, 'there is a moment to draw')
}

// A frame no longer than `edge`, on a canvas of its own. It is made small from its pixels and
// never by way of a shared canvas: WebKit draws one canvas onto another late, and showed there
// the frame put on it since.
async function frame_blob(
  gif: Gif, pixels: Uint8ClampedArray, edge: number,
): Promise<Blob | null> {
  assert(edge > 0, 'a frame has a size')
  const scale = Math.min(1, edge / Math.max(gif.width, gif.height))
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

// Fewer shades, which no agent misses, make a picture about a third shorter to send. Black and
// white stay themselves. What is clear is drawn over white.
export function pixels_plain(pixels: Uint8ClampedArray<ArrayBuffer>) {
  assert(pixels.length % 4 === 0, 'pixels are whole')
  for (let at = 0; at < pixels.length; at++) {
    if (at % 4 === 3) {
      pixels[at] = 255
      continue
    }

    const alpha = pixels[at - (at % 4) + 3]!
    const value = Math.round(255 + (pixels[at]! - 255) * (alpha / 255))
    pixels[at] = (value & 0xf8) | (value >> 5)
  }

  assert(pixels.length === 0 || pixels[3] === 255, 'nothing is clear')
  return pixels
}

type Drawn = { picture: CropDraft; still: CropDraft; frames: GifFrame[]; cells: readonly Cell[] }

// The picture of a GIF's few frames, and what this device shows of it.
async function gif_drawn(gif: Gif, session: string): Promise<Drawn | null> {
  const count = Math.min(gif.frames.length, gif_frames_seen_max)
  const { width, height, cells } = gif_sheet(gif.width, gif.height, count, gif_sent_edge_max)
  const sheet = canvas_of(width, height)

  if (sheet === null) return null

  const { canvas, context } = sheet
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#1c1b18'
  context.font = '600 14px ui-sans-serif, system-ui, sans-serif'
  context.textBaseline = 'middle'
  gif_heads(gif.ms).forEach((line, at) =>
    context.fillText(line, gap_px, (at + 0.5) * label_px + 2, width - 2 * gap_px))
  const frames: GifFrame[] = []
  let first: Blob | null = null
  await moments_each(gif, count, async (pixels, at_ms) => {
    const cell = cells[frames.length]!
    context.fillText(gif_label(frames.length, at_ms), cell.x, cell.y - label_px / 2, cell.width)
    const small = pixels_plain(pixels_shrunk(pixels, gif, cell))
    context.putImageData(new ImageData(small, cell.width, cell.height), cell.x, cell.y)
    first ??= await frame_blob(gif, pixels, still_edge_max)
    const blob = await frame_blob(gif, pixels, strip_edge_px)
    if (blob !== null) frames.push({ blob, at_ms })
  })
  const blob = await png_of(canvas)
  canvas.width = canvas.height = 0

  if (blob === null || first === null || frames.length !== cells.length) return null

  assert(cells.length <= gif_frames_seen_max, 'a few frames are sent')
  assert(cells.length > 1, 'a motion is more than one frame')
  const [picture, still] = await Promise.all([blob, first].map((one) =>
    picture_draft(one, session)))
  return { picture: picture!, still: still!, frames, cells }
}

// The picture a message carries for this GIF, which is held here from now on; null for one that
// does not move, or that cannot be read frame by frame, which goes as the picture it shows.
export async function gif_draft(file: Blob, session: string): Promise<CropDraft | null> {
  const gif = gif_read(new Uint8Array(await file.arrayBuffer()))

  if (gif === null || gif.frames.length < 2) return null

  const drawn = await gif_drawn(gif, session)

  if (drawn === null) return null

  const { picture, still, frames, cells } = drawn
  const blob = new Blob([file], { type: 'image/gif' })
  const before = held.get(picture.png)

  if (before !== undefined) URL.revokeObjectURL(before.url)

  held.delete(picture.png)
  held.set(picture.png, {
    url: URL.createObjectURL(blob), blob, seconds: gif.ms / 1000, still, frames,
    there: told({ sheet: picture, cells }),
  })

  for (const [key, old] of [...held].slice(0, -held_max)) {
    URL.revokeObjectURL(old.url)
    held.delete(key)
  }

  assert(held.has(picture.png), 'the newest is held')
  assert(held.size <= held_max, 'only the newest are held')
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

export type GifWhole = {
  readonly blob: Blob
  readonly width: number
  readonly height: number
  readonly seconds: number
  readonly frames: readonly GifFrame[]
}

// All of a GIF from Giphy, with the moments its agent was given, once it is opened.
export async function gif_whole(id: string, gone: AbortSignal): Promise<GifWhole | null> {
  try {
    const signal = AbortSignal.any([gone, AbortSignal.timeout(whole_ms)])
    const response = await fetch(gif_file(id, 'whole'), { signal })

    if (!response.ok) {
      reply_unused(response)
      return null
    }

    const blob = await response.blob()
    if (blob.size > gif_bytes_max) return null

    const gif = gif_read(new Uint8Array(await blob.arrayBuffer()))
    if (gif === null) return null

    const frames: GifFrame[] = []
    await moments_each(gif, strip_count_max, async (pixels, at_ms) => {
      const small = gone.aborted ? null : await frame_blob(gif, pixels, strip_edge_px)
      if (small !== null) frames.push({ blob: small, at_ms })
    })
    assert(frames.length <= strip_count_max, 'a few moments are shown')
    const { width, height, ms } = gif
    return gone.aborted ? null : { blob, width, height, seconds: ms / 1000, frames }
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return null
  }
}
