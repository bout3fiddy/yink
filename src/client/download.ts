import type { Editor, TLShape } from 'tldraw'
import { artifact_name, path_pdf, pdf_hash, pdf_type } from '../shared/artifact'
import { picture_hash_of, picture_src } from '../shared/board_picture'
import { board_query } from '../shared/board_session'
import { canvas_video_src } from '../shared/canvas_video'
import { video_bytes_max } from '../shared/chat_video'

export type Download = { src: string; name: string; bytes: number; type: string }

export function downloadable(shape?: TLShape): boolean {
  return !!shape && (shape.type === 'image' || shape.type === 'video' || !!pdf_hash(shape))
}

export function download_for(editor: Editor, session: string, shape: TLShape): Download | null {
  const filename = shape.meta.filename
  const pdf = pdf_hash(shape)
  if (pdf) {
    const src = path_pdf + '?' + board_query(session) + '&hash=' + pdf
    const name = artifact_name(filename, pdf, 'pdf')
    const bytes = shape.meta.bytes
    if (typeof bytes !== 'number' || !size_valid(bytes)) return null
    return { src, name, bytes, type: pdf_type }
  }

  if (shape.type !== 'image' && shape.type !== 'video') return null
  const id = shape.props.assetId
  const hash = picture_hash_of(id)
  const asset = id && editor.getAsset(id)
  if (!hash || !asset || asset.type !== shape.type) return null
  const { fileSize: bytes, mimeType: type } = asset.props
  if (!bytes || !size_valid(bytes) || !type) return null
  const image = shape.type === 'image'
  const src = image ? picture_src(session, hash) : canvas_video_src(session, hash)
  const ext = image ? 'png' : type === 'video/mp4' ? 'mp4' : 'mov'
  const name = artifact_name(filename, hash, ext)
  return { src, name, bytes, type }
}

const size_valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= video_bytes_max

// Only small files may be assembled in RAM. The direct line is pull-driven. Wait for each
// write before reading again, including when the computer is much faster than the device.
export const memory_bytes = 8 * 1024 * 1024
type Save = {
  signal: AbortSignal
  progress: (percent: number) => void
  request?: (src: string, init: RequestInit) => Promise<Response>
}
type Ready = { blob: Blob; discard(): Promise<void> }

// A download is held in one place. Only a loading transfer owns a controller.
// A waiting transfer owns a complete file until Save or cancellation.
export type Transfer =
  | { kind: 'idle' }
  | { kind: 'loading'; controller: AbortController; percent: number }
  | { kind: 'waiting'; ready: Ready }
  | { kind: 'done' }
  | { kind: 'failed'; storage: boolean }

export function download_cancel(state: Transfer) {
  if (state.kind === 'loading') state.controller.abort()
  if (state.kind === 'waiting') void state.ready.discard()
}

function deliver(ready: Ready, name: string) {
  const link = document.createElement('a')
  link.download = name
  link.href = URL.createObjectURL(ready.blob)
  link.click()
  // The browser takes the file asynchronously, after this press has returned.
  window.setTimeout(() => {
    URL.revokeObjectURL(link.href)
    void ready.discard()
  }, 60_000)
}

const browser = { prepare, deliver, allowed: () => navigator.userActivation?.isActive !== false }

export async function download_press(
  file: Download,
  state: Transfer,
  show: (state: Transfer) => void,
  device = browser,
): Promise<void> {
  if (state.kind === 'loading' || state.kind === 'done') return
  if (state.kind === 'waiting') {
    device.deliver(state.ready, file.name)
    return show({ kind: 'done' })
  }

  const controller = new AbortController()
  const { signal } = controller
  const progress = (percent: number) => {
    if (!signal.aborted) show({ kind: 'loading', controller, percent })
  }
  progress(0)
  try {
    const ready = await device.prepare(file, { signal, progress })
    if (signal.aborted) return await ready.discard()
    // A slow transfer can outlast the browser's permission from the first press.
    if (!device.allowed()) return show({ kind: 'waiting', ready })
    device.deliver(ready, file.name)
    show({ kind: 'done' })
  } catch (error) {
    if (!signal.aborted) show({ kind: 'failed', storage: error instanceof StorageUnavailable })
  }
}

export async function prepare(file: Download, save: Save): Promise<Ready> {
  const { signal } = save
  if (!size_valid(file.bytes)) throw Error('Invalid size')
  const disk = file.bytes > memory_bytes ? await scratch(file.name) : null
  if (!disk && file.bytes > 2 * memory_bytes) throw new StorageUnavailable()
  try {
    const stream = await file_stream(file, save)
    if (!disk) {
      const headers = { 'content-type': file.type }
      const blob = await new Response(stream, { headers }).blob()
      return { blob, discard: async () => {} }
    }
    await stream.pipeTo(disk.sink, { signal })
    const blob = await disk.handle.getFile()
    if (blob.size !== file.bytes) throw Error('Incomplete file')
    return { blob, discard: disk.discard }
  } catch (error) {
    await disk?.sink.abort().catch(() => undefined)
    await disk?.discard()
    throw error
  }
}

async function file_stream(file: Download, save: Save) {
  const { signal } = save
  const response = await (save.request ?? fetch)(file.src, { signal })
  if (!response.body || response.status !== 200 ||
      response.headers.get('content-type') !== file.type ||
      Number(response.headers.get('content-length')) !== file.bytes) {
    await response.body?.cancel()
    throw Error('File unavailable')
  }
  let read = 0
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform(piece, controller) {
      read += piece.byteLength
      if (read > file.bytes) throw Error('File grew')
      controller.enqueue(piece)
      save.progress(Math.floor(100 * read / file.bytes))
    },
    flush() {
      if (read !== file.bytes) throw Error('File incomplete')
    },
  })
  return response.body.pipeThrough(count, { signal })
}

export class StorageUnavailable extends Error {}

// Private windows may deny storage entirely. Never fall back to an unbounded blob.
// An interrupted browser may leave a file behind. Reclaim only our own old scratch files.
async function scratch(name: string) {
  let discard = async () => {}
  try {
    const root = await navigator.storage.getDirectory()
    const files = await root.getDirectoryHandle('yink-downloads', { create: true })
    await sweep(files).catch(() => undefined)
    const key = Date.now() + '-' + crypto.randomUUID() + '.' + name.split('.').pop()
    const handle = await files.getFileHandle(key, { create: true })
    discard = () => files.removeEntry(key).catch(() => undefined)
    const sink = await handle.createWritable()
    return { handle, sink, discard }
  } catch {
    await discard()
    return null
  }
}

async function sweep(files: FileSystemDirectoryHandle) {
  const before = Date.now() - 24 * 60 * 60 * 1000
  const entries = files as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }
  for await (const key of entries.keys()) {
    const stamp = /^(\d{13})-[a-f0-9-]{36}\.(pdf|mp4|mov)$/.exec(key)
    if (stamp && Number(stamp[1]) < before) await files.removeEntry(key)
  }
}
