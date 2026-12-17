// A picture the person chooses, pastes or drops, such as a screenshot taken on the iPad, made
// into what a crop of the canvas already is: one bounded PNG. The browser decodes whatever it
// was given and the page draws it again, smaller if need be, so only pixels of a known size
// leave the device, never the file, its name, or what a camera wrote into it.

import { crop_bytes_max, crop_draft_valid, png_header, type CropDraft } from '../shared/chat_crop'
import { picture_shrink, picture_size } from '../shared/picture_fit'
import { blob_worker_start, type BlobWorker } from './canvas_blob_worker'
import { png_pixels_only } from '../shared/png'

// What the page will ask a browser to decode. A screenshot is a few megabytes and a few
// million pixels; a phone's largest photo is 48 million, which a pad can still hold decoded.
export const picture_file_bytes_max = 48 * 1024 * 1024
export const picture_source_pixels_max = 50_000_000
const attempts_max = 8

// Written for the person choosing: each says what to do next.
export class PictureError extends Error {}

const unreadable = () => new PictureError('Cannot read this picture. Choose another.')

// The first image among what was chosen, pasted or dropped, if any.
export function picture_among(files: FileList | null | undefined): File | null {
  for (const file of Array.from(files ?? [])) {
    if (file.type.startsWith('image/')) return file
  }

  return null
}

// Every image among what was chosen, pasted or dropped, in the order given.
export function pictures_among(files: FileList | null | undefined): File[] {
  return Array.from(files ?? []).filter((file) => file.type.startsWith('image/'))
}

export const base64_bytes = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

export function bytes_base64(bytes: Uint8Array): string {
  let binary = ''

  for (let start = 0; start < bytes.length; start += 0x4000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x4000))
  }

  return btoa(binary)
}

// The picture's size, read from its header before anything is decoded.
export async function picture_measure(file: Blob): Promise<{ width: number; height: number }> {
  if (file.size === 0 || file.size > picture_file_bytes_max) {
    throw new PictureError('This picture is too large to read. Choose a smaller one.')
  }
  const url = URL.createObjectURL(file)
  const image = new Image()
  image.decoding = 'async'

  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(unreadable())
      image.src = url
    })
    const { naturalWidth: width, naturalHeight: height } = image
    if (width < 1 || height < 1) throw unreadable()
    if (width * height > picture_source_pixels_max) {
      throw new PictureError('This picture is too large to read. Choose a smaller one.')
    }
    return { width, height }
  } finally {
    URL.revokeObjectURL(url)
    image.removeAttribute('src')
  }
}

// Device images, their chat tiles and pasted board pictures all pay for
// the same first draw. Keep the original file on this device. The native
// fallback also handles SVG files that a worker cannot decode.
type Size = { width: number; height: number }
export function picture_resizer(
  file: Blob,
  native = (size: Size) => native_png(file, size),
  worker: Pick<BlobWorker, 'picture'> | null = blob_worker_start(),
) {
  type Encoder = { kind: 'worker'; worker: Pick<BlobWorker, 'picture'> } | { kind: 'native' }
  let encoder: Encoder = worker ? { kind: 'worker', worker } : { kind: 'native' }
  return async (size: Size) => {
    if (encoder.kind === 'native') return native(size)
    const made = await encoder.worker.picture(file, size)
    if (made) return made
    encoder = { kind: 'native' }
    return native(size)
  }
}

export async function native_png(
  file: Blob,
  { width, height }: Size,
  decoded?: HTMLImageElement,
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  let bitmap: ImageBitmap | undefined
  try {
    if (!decoded) bitmap = await createImageBitmap(file)
    const context = canvas.getContext('2d')
    if (!context) throw unreadable()
    context.imageSmoothingQuality = 'high'
    context.drawImage(decoded ?? bitmap!, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
    if (!blob) throw unreadable()
    return blob
  } catch {
    throw unreadable()
  } finally {
    bitmap?.close()
    canvas.width = canvas.height = 0
  }
}

export async function picture_draft(file: Blob, session: string): Promise<CropDraft> {
  if (!file.type.startsWith('image/')) throw new PictureError('Choose a picture.')

  const source = await picture_measure(file)
  const resize = picture_resizer(file)
  let shrink = 1

  for (let attempt = 0; attempt < attempts_max; attempt++) {
    const size = picture_size(source.width, source.height, shrink)

    if (size === null) throw new PictureError('This picture is too narrow to send whole.')

    const blob = await resize(size)
    const pixels = png_pixels_only(new Uint8Array(await blob.arrayBuffer()))
    if (pixels === null) throw unreadable()

    if (pixels.byteLength > crop_bytes_max) {
      shrink = picture_shrink(shrink, pixels.byteLength, crop_bytes_max)
      continue
    }

    const draft = { session, png: bytes_base64(pixels), ...size }
    const header = png_header(draft.png)

    if (header?.width_px !== size.width || header.height_px !== size.height) throw unreadable()

    if (!crop_draft_valid(draft, session)) throw unreadable()

    return draft
  }

  throw new PictureError('This picture has too much detail to send. Choose a simpler one.')
}
