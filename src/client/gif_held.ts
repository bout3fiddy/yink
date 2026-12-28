// A GIF held for a message. An agent reads pictures, not motion: so what is sent is one picture
// of its frames, in order, each with the moment it comes, and the GIF itself stays on this
// device, where it plays in the row above the words and in the message once sent. A page
// reloaded before the message is sent keeps only the picture.

import { assert } from '../shared/assert'
import {
  crop_bytes_max, crop_edge_max, crop_pixels_max, pictures_count_max, type CropDraft,
} from '../shared/chat_crop'
import { gif_moments, gif_pictures, gif_read, pixels_shrunk, type Gif } from '../shared/gif'
import { picture_shrink } from '../shared/picture_fit'
import { picture_draft } from './picture_attach'

// Three rows of three: enough to follow a motion, each large enough to read a face in.
export const gif_frames_shown_max = 9
const columns_max = 3
const gap_px = 8
const label_px = 22

// The picture says itself what it is, over the frames: whoever is given it has no other word of it.
const heads = 2
const head_width_min_px = 260
const cell_edge_max = 480
const strip_edge_px = 160
const attempts_max = 8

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
}

// By the picture sent in its place. The oldest are let go first.
const held = new Map<string, GifHeld>()
const held_max = 2 * pictures_count_max

export const gif_held = (picture: Pick<CropDraft, 'png'>) => held.get(picture.png)

// A second and a half is 1.5 s; twelve are 12 s.
export function gif_length(seconds: number): string {
  assert(seconds > 0, 'a GIF lasts a while')
  return `${seconds < 10 ? Math.max(0.1, Math.round(seconds * 10) / 10) : Math.round(seconds)} s`
}

export type SheetLaid = {
  readonly width: number
  readonly height: number
  readonly cells: readonly { x: number; y: number; width: number; height: number }[]
}

// Where each frame goes, under its moment, and all of them within what a message carries.
export function gif_sheet(width: number, height: number, count: number, shrink = 1): SheetLaid {
  assert(width > 0 && height > 0 && count > 1, 'a motion is more than one frame')
  assert(shrink > 0 && shrink <= 1, 'a sheet is only ever made smaller')
  const columns = count === 4 ? 2 : Math.min(columns_max, count)
  const rows = Math.ceil(count / columns)
  const across = (columns + 1) * gap_px
  const down = heads * label_px + rows * (label_px + gap_px)
  let scale = Math.min(cell_edge_max / Math.max(width, height), 1)
  scale = Math.min(scale, (crop_edge_max - across) / (columns * width))
  scale = Math.min(scale, (crop_edge_max - down) / (rows * height))
  let laid = { width: 0, height: 0, cell: { width: 0, height: 0 } }

  // The gaps do not shrink with the frames, so the size that fits is stepped to.
  for (let at = scale * shrink; ; at *= 0.95) {
    const cell = {
      width: Math.max(1, Math.floor(width * at)),
      height: Math.max(1, Math.floor(height * at)),
    }
    const width_px = Math.max(head_width_min_px, across + columns * cell.width)
    laid = { width: width_px, height: down + rows * cell.height, cell }

    if (laid.width * laid.height <= crop_pixels_max) break
  }

  const { cell } = laid
  const cells = Array.from({ length: count }, (_, index) => ({
    x: gap_px + (index % columns) * (cell.width + gap_px),
    y: (heads + 1) * label_px + Math.floor(index / columns) * (cell.height + label_px + gap_px),
    ...cell,
  }))
  assert(laid.width <= crop_edge_max && laid.height <= crop_edge_max, 'the sheet fits a message')
  return { width: laid.width, height: laid.height, cells }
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

type Cell = { canvas: HTMLCanvasElement; at_ms: number }

// The moments chosen, each on a canvas of its own, no larger than the sheet could show it. They
// are made small from their pixels and never by way of a shared canvas: WebKit draws one canvas
// onto another late, and showed there the frame put on it since.
async function cells_drawn(gif: Gif): Promise<Cell[] | null> {
  const chosen = gif_moments(gif, gif_frames_shown_max)
  const scale = Math.min(1, cell_edge_max / Math.max(gif.width, gif.height))
  const width = Math.max(1, Math.round(gif.width * scale))
  const height = Math.max(1, Math.round(gif.height * scale))
  const cells: Cell[] = []
  let rested = performance.now()

  for (const { at_ms, pixels } of gif_pictures(gif, chosen)) {
    if (pixels !== null) {
      const cell = canvas_of(width, height)

      if (cell === null) return null

      const small = pixels_shrunk(pixels, gif, { width, height })
      cell.context.putImageData(new ImageData(small, width, height), 0, 0)
      cells.push({ canvas: cell.canvas, at_ms })
    }

    if (performance.now() - rested > breath_ms) {
      await breath()
      rested = performance.now()
    }
  }

  assert(cells.length === chosen.length, 'every moment chosen is drawn')
  return cells
}

const moment = (ms: number) => `${(ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2)} s`

async function sheet_draft(gif: Gif, cells: Cell[], session: string): Promise<CropDraft | null> {
  let shrink = 1

  for (let attempt = 0; attempt < attempts_max; attempt++) {
    const laid = gif_sheet(gif.width, gif.height, cells.length, shrink)
    const sheet = canvas_of(laid.width, laid.height)

    if (sheet === null) return null

    const { canvas, context } = sheet
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, laid.width, laid.height)
    context.fillStyle = '#1c1b18'
    context.font = '600 14px ui-sans-serif, system-ui, sans-serif'
    context.textBaseline = 'middle'
    context.imageSmoothingQuality = 'high'
    const title = `GIF, ${gif_length(gif.ms / 1000)}, frames in order`
    const across_px = laid.width - 2 * gap_px
    context.fillText(title, gap_px, label_px / 2 + 2, across_px)
    context.fillText('Sent alone: a mood, never a yes', gap_px, 1.5 * label_px + 2, across_px)

    for (const [index, cell] of cells.entries()) {
      const { x, y, width, height } = laid.cells[index]!
      context.fillText(`${index + 1}  ${moment(cell.at_ms)}`, x, y - label_px / 2, width)
      context.drawImage(cell.canvas, x, y, width, height)
    }

    const blob = await png_of(canvas)
    canvas.width = canvas.height = 0

    if (blob === null) return null
    if (blob.size <= crop_bytes_max) return picture_draft(blob, session)

    shrink = picture_shrink(shrink, blob.size, crop_bytes_max)
  }

  return null
}

// A little copy of each moment, for the strip under the GIF once it is opened.
async function strip_drawn(cells: readonly Cell[]): Promise<GifFrame[] | null> {
  const frames: GifFrame[] = []

  for (const { canvas, at_ms } of cells) {
    const scale = Math.min(1, strip_edge_px / Math.max(canvas.width, canvas.height))
    const width = Math.max(1, Math.round(canvas.width * scale))
    const small = canvas_of(width, Math.max(1, Math.round(canvas.height * scale)))
    small?.context.drawImage(canvas, 0, 0, small.canvas.width, small.canvas.height)
    const blob = small && (await png_of(small.canvas))

    if (!blob) return null

    frames.push({ blob, at_ms })
  }

  return frames
}

// The picture a message carries for this GIF, which is held here from now on; null for one that
// does not move, or that cannot be read frame by frame, which goes as the picture it shows.
export async function gif_draft(file: Blob, session: string): Promise<CropDraft | null> {
  const gif = gif_read(new Uint8Array(await file.arrayBuffer()))

  if (gif === null || gif.frames.length < 2) return null

  const cells = await cells_drawn(gif)

  if (cells === null) return null

  const picture = await sheet_draft(gif, cells, session)
  const first = await png_of(cells[0]!.canvas)
  const frames = await strip_drawn(cells)

  for (const { canvas } of cells) canvas.width = canvas.height = 0

  if (picture === null || first === null || frames === null) return null

  const still = await picture_draft(first, session)
  const blob = new Blob([file], { type: 'image/gif' })
  const before = held.get(picture.png)

  if (before !== undefined) URL.revokeObjectURL(before.url)

  held.delete(picture.png)
  held.set(picture.png, {
    url: URL.createObjectURL(blob), blob, seconds: gif.ms / 1000, still, frames,
  })

  for (const [key, old] of [...held].slice(0, -held_max)) {
    URL.revokeObjectURL(old.url)
    held.delete(key)
  }

  return picture
}
