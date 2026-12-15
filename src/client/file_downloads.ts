// How each board file's download stands, shared by every place that offers it: its card on the
// canvas, the answer that pins it and the list of the board's files. Pressing Download in one
// shows the same progress in all of them. A download is fetched whole (`download.ts`), then
// handed to the browser; a slow one can outlast the browser's leave from the first press, and
// then waits for one more press, Save.

import { atom, useValue } from 'tldraw'
import { assert } from '../shared/assert'
import { download_cancel, download_press, type Download, type Transfer } from './download'

export type FileState =
  | Exclude<Transfer, { kind: 'failed' }>
  | { kind: 'failed'; message: string }

const idle: Transfer = { kind: 'idle' }
const states = atom<ReadonlyMap<string, Transfer>>('file downloads', new Map())

// A file shown as done goes back to offering Download after a while, so it can be taken again.
const done_shown_ms = 6000

function state_set(src: string, state: Transfer) {
  const next = new Map(states.get())

  if (state.kind === 'idle') next.delete(src)
  else next.set(src, state)

  states.set(next)
  if (state.kind === 'done') {
    window.setTimeout(() => {
      if (states.get().get(src) === state) state_set(src, idle)
    }, done_shown_ms)
  }
}

export function use_file_state(file: Download | null): FileState {
  const src = file?.src
  const state = useValue('file download', () => (src ? states.get().get(src) : null) ?? idle, [src])
  if (state.kind !== 'failed') return state
  const message = state.storage
    ? 'This file needs storage. Leave private browsing and check free space.'
    : 'Download stopped. Check the connection.'
  return { kind: 'failed', message }
}

// Download pressed: starts the file, or, when it is fetched and waiting, saves it.
export async function file_download(file: Download): Promise<void> {
  assert(file.bytes > 0 && file.name.length > 0, 'a file to download has a name and a size')
  const state = states.get().get(file.src) ?? idle
  await download_press(file, state, (next) => state_set(file.src, next))
}

export function file_download_stop(file: Download): void {
  download_cancel(states.get().get(file.src) ?? idle)
  state_set(file.src, idle)
}

export function file_size(bytes: number): string {
  assert(bytes > 0, 'a file has a size')
  return bytes < 1024 * 1024
    ? Math.ceil(bytes / 1024) + ' KB'
    : (bytes / 1024 / 1024).toFixed(1) + ' MB'
}
