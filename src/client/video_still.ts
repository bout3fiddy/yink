// Canvas stills and export frames both use the same native range reader.
// The deadline includes time in line. Playback after a tap never waits here.
import type { TLStore } from 'tldraw'
import type { PictureReads } from './picture_reads'
import { time_real, type Time } from '../shared/time'

export const media_reads = new WeakMap<TLStore, PictureReads<string>>()

export function video_still(
  reads: PictureReads<string> | undefined,
  film: HTMLVideoElement,
  src: string,
  gone: AbortSignal | undefined,
  wait_ms: number,
  time: Time = time_real,
): Promise<string | null> {
  if (gone?.aborted) return Promise.resolve(null)
  let done!: (value: string | null) => void
  const ready = new Promise<string | null>((resolve) => { done = resolve })
  type Frame =
    | { phase: 'queued' | 'settled' }
    | { phase: 'loading'; board?: AbortSignal }
  let frame: Frame = { phase: 'queued' }
  const timer = time.timeout_set(stop, wait_ms)
  gone?.addEventListener('abort', stop, { once: true })

  function finish(value: string | null) {
    if (frame.phase === 'settled') return
    const board = frame.phase === 'loading' ? frame.board : undefined
    frame = { phase: 'settled' }
    time.timeout_clear(timer)
    gone?.removeEventListener('abort', stop)
    board?.removeEventListener('abort', stop)
    film.removeEventListener('loadeddata', loaded)
    film.removeEventListener('error', failed)
    done(value)
  }
  function loaded() {
    finish(src)
  }
  function failed() {
    finish(null)
  }
  function stop() {
    if (frame.phase === 'settled') return
    if (frame.phase === 'queued') reads?.discard(start)
    else {
      film.removeAttribute('src')
      film.load()
    }
    finish(null)
  }
  function start(signal?: AbortSignal) {
    if (frame.phase !== 'queued') return ready
    frame = { phase: 'loading', board: signal }
    signal?.addEventListener('abort', stop, { once: true })
    film.addEventListener('loadeddata', loaded)
    film.addEventListener('error', failed)
    film.src = src
    return ready
  }

  if (reads) void reads.read(start).then(finish)
  else start(gone)
  return ready
}
