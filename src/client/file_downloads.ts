// How each board file's download stands, shared by every place that offers it: its card on the
// canvas, the answer that pins it and the list of the board's files. Pressing Download in one
// shows the same progress in all of them. A download is fetched whole (`download.ts`), then
// handed to the browser; a slow one can outlast the browser's leave from the first press, and
// then waits for one more press, Save.

import { atom, useValue } from 'tldraw'
import { assert } from '../shared/assert'
import { prepare, StorageUnavailable, type Download } from './download'

export type FileState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly percent: number }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'done' }
  | { readonly kind: 'failed'; readonly message: string }

type Ready = Awaited<ReturnType<typeof prepare>>
type Running = { controller: AbortController; ready: Ready | null }

const idle: FileState = { kind: 'idle' }
const states = atom<ReadonlyMap<string, FileState>>('file downloads', new Map())
const running = new Map<string, Running>()

// A file shown as done goes back to offering Download after a while, so it can be taken again.
const done_shown_ms = 6000

function state_set(src: string, state: FileState) {
  const next = new Map(states.get())

  if (state.kind === 'idle') next.delete(src)
  else next.set(src, state)

  states.set(next)
}

export function use_file_state(file: Download | null): FileState {
  return useValue('file download', () => (file ? states.get().get(file.src) : null) ?? idle, [
    file?.src,
  ])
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

function finish(file: Download) {
  running.delete(file.src)
  state_set(file.src, { kind: 'done' })
  window.setTimeout(() => {
    if (states.get().get(file.src)?.kind === 'done') state_set(file.src, idle)
  }, done_shown_ms)
}

// Download pressed: starts the file, or, when it is fetched and waiting, saves it.
export async function file_download(file: Download): Promise<void> {
  assert(file.bytes > 0 && file.name.length > 0, 'a file to download has a name and a size')
  const now = running.get(file.src)

  if (now?.ready) {
    deliver(now.ready, file.name)
    return finish(file)
  }

  if (now) return

  const controller = new AbortController()
  const { signal } = controller
  running.set(file.src, { controller, ready: null })
  state_set(file.src, { kind: 'loading', percent: 0 })
  const progress = (percent: number) => {
    if (!signal.aborted) state_set(file.src, { kind: 'loading', percent })
  }

  try {
    const ready = await prepare(file, { signal, progress })

    if (signal.aborted) return await ready.discard()

    if (navigator.userActivation?.isActive === false) {
      running.set(file.src, { controller, ready })
      return state_set(file.src, { kind: 'waiting' })
    }

    deliver(ready, file.name)
    finish(file)
  } catch (error) {
    if (signal.aborted) return

    running.delete(file.src)
    const message =
      error instanceof StorageUnavailable
        ? 'This file needs storage. Leave private browsing and check free space.'
        : 'Download stopped. Check the connection.'
    state_set(file.src, { kind: 'failed', message })
  }
}

export function file_download_stop(file: Download): void {
  const now = running.get(file.src)
  running.delete(file.src)
  now?.controller.abort()
  void now?.ready?.discard()
  state_set(file.src, idle)
}

export function file_size(bytes: number): string {
  assert(bytes > 0, 'a file has a size')
  return bytes < 1024 * 1024
    ? Math.ceil(bytes / 1024) + ' KB'
    : (bytes / 1024 / 1024).toFixed(1) + ' MB'
}
