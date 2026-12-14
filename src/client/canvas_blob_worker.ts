// A canvas's picture file, made by a worker. WebKit makes a PNG on the main thread, and the
// stage's picture of a whole board, up to 3072 pixels on its longest side, held a shown stage
// for 0.2 to 0.4 s each time it was drawn. The worker is given a copy of the canvas as it is
// when asked, so the page goes on while the file is made. Chromium already makes it elsewhere,
// and the copy costs it little.

import { assert } from '../shared/assert'

// Pictures being made at once. The stage makes one at a time; many would mean a leak.
const blobs_waiting_max = 64

const worker_source = `onmessage = async ({ data: [id, bitmap, type, quality] }) => {
  let blob = null
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('bitmaprenderer').transferFromImageBitmap(bitmap)
    blob = await canvas.convertToBlob({ type, quality })
  } catch {}
  postMessage([id, blob])
}`

export type BlobWorker = {
  // The file of what the canvas shows now, or null where the worker could not make it.
  blob(canvas: HTMLCanvasElement, type?: string, quality?: unknown): Promise<Blob | null>
}

// Null where a worker cannot draw.
export function blob_worker_start(): BlobWorker | null {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return null

  const source = new Blob([worker_source], { type: 'text/javascript' })
  const worker = new Worker(URL.createObjectURL(source))
  const waiting = new Map<number, (blob: Blob | null) => void>()
  let id_last = 0

  worker.onmessage = ({ data: [id, blob] }: MessageEvent<[number, Blob | null]>) => {
    const resolve = waiting.get(id)

    if (resolve === undefined) return

    waiting.delete(id)
    resolve(blob)
  }

  const blob = async (canvas: HTMLCanvasElement, type?: string, quality?: unknown) => {
    assert(waiting.size < blobs_waiting_max, 'pictures being made are bounded')
    const bitmap = await createImageBitmap(canvas)
    id_last += 1
    const id = id_last
    const made = new Promise<Blob | null>((resolve) => waiting.set(id, resolve))
    worker.postMessage([id, bitmap, type ?? 'image/png', quality], [bitmap])
    return made
  }
  return { blob }
}
