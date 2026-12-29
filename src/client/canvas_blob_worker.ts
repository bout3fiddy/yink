import { assert } from '../shared/assert'
import { time_real, type Time } from '../shared/time'

const blobs_waiting_max = 64

const worker_source = `onmessage = async ({ data }) => {
  const { id, source, type, quality, size } = data
  let blob = null
  let bitmap = null
  try {
    bitmap = size ? await createImageBitmap(source) : source
    const { width, height } = size ?? bitmap
    const canvas = new OffscreenCanvas(width, height)
    if (data.mask) {
      const context = canvas.getContext('2d')
      context.drawImage(bitmap, 0, 0)
      const pixels = context.getImageData(0, 0, width, height).data
      const alpha = new Uint8Array(width * height)
      for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[4 * i + 3]
      blob = new Blob([alpha])
    } else if (size) {
      const context = canvas.getContext('2d')
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, width, height)
    } else {
      canvas.getContext('bitmaprenderer').transferFromImageBitmap(bitmap)
    }
    if (!data.mask) blob = await canvas.convertToBlob({ type, quality })
  } catch {
  } finally {
    bitmap?.close()
  }
  postMessage([id, blob])
}`

export function canvas_worker_script(prepare: boolean) {
  if (!prepare) return worker_source
  return worker_source + `
try {
  const canvas = new OffscreenCanvas(8, 8)
  const brush = canvas.getContext('2d')
  brush.fillRect(0, 0, 8, 8)
  brush.getImageData(0, 0, 1, 1)
} catch {
}`
}

type Size = { width: number; height: number }
type Job =
  | { source: Blob; type: 'image/png'; size: Size }
  | { source: HTMLCanvasElement; type: string; quality?: unknown; size?: never }
  | { source: ImageBitmap; mask: true; size?: never }
type Answer = (blob: Blob | null) => void
const paint_wait_ms = 8_000

export type BlobWorker = {
  blob(canvas: HTMLCanvasElement, type?: string, quality?: unknown): Promise<Blob | null>
  picture(source: Blob, size: Size): Promise<Blob | null>
  alpha(source: ImageBitmap): Promise<Blob | null>
}

type Encoder =
  | { phase: 'cold' | 'unsupported' }
  | { phase: 'available'; worker: BlobWorker }
let shared: Encoder = { phase: 'cold' }

export function blob_worker_start(prepare = false): BlobWorker | null {
  if (shared.phase === 'available') return shared.worker
  if (shared.phase === 'unsupported') return null
  shared = { phase: 'unsupported' }
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return null

  const source = new Blob([canvas_worker_script(prepare)], { type: 'text/javascript' })
  const url = URL.createObjectURL(source)
  try {
    shared = { phase: 'available', worker: canvas_encoder(new Worker(url)) }
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
  return shared.worker
}

export function canvas_encoder(
  worker: Worker,
  time: Time = time_real,
  snapshot = (canvas: HTMLCanvasElement) => createImageBitmap(canvas),
): BlobWorker {
  const waiting = new Map<number, Answer>()
  let last = 0
  let phase: 'serving' | 'stopped' = 'serving'
  worker.onmessage = ({ data: [id, blob] }: MessageEvent<[number, Blob | null]>) => {
    waiting.get(id)?.(blob)
  }
  const stop = () => {
    if (phase === 'stopped') return
    phase = 'stopped'
    worker.terminate()
    for (const resolve of waiting.values()) resolve(null)
  }

  worker.onerror = worker.onmessageerror = stop

  async function post(id: number, job: Job) {
    const bitmap = 'mask' in job ? job.source : job.size ? null : await snapshot(job.source)
    try {
      if (!waiting.has(id)) return
      const source = bitmap ?? job.source
      worker.postMessage({ id, ...job, source }, bitmap ? [bitmap] : [])
    } finally {
      bitmap?.close()
    }
  }

  function send(job: Job): Promise<Blob | null> {
    if (phase === 'stopped' || waiting.size >= blobs_waiting_max) return Promise.resolve(null)
    const id = ++last
    return new Promise((resolve) => {
      const finish = (blob: Blob | null) => {
        if (!waiting.delete(id)) return
        time.timeout_clear(timer)
        resolve(blob)
      }
      const timer = time.timeout_set(stop, paint_wait_ms)
      waiting.set(id, finish)
      assert(waiting.size <= blobs_waiting_max, 'pictures being made are bounded')
      void post(id, job).catch(() => finish(null))
    })
  }
  return {
    blob: (source, type, quality) => send({ source, type: type ?? 'image/png', quality }),
    picture: (source, size) => send({ source, size, type: 'image/png' }),
    alpha: (source) => send({ source, mask: true }),
  }
}

export async function picture_alpha(bitmap: ImageBitmap, width: number, height: number) {
  try {
    if (bitmap.width !== width || bitmap.height !== height) return null
    if (width > 256 || height > 256) return null
    const mask = await blob_worker_start()?.alpha(bitmap)
    if (!mask || mask.size !== width * height) return null
    return new Uint8Array(await mask.arrayBuffer())
  } catch {
    return null
  } finally {
    bitmap.close()
  }
}
