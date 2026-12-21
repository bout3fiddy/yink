// Keeps the server's image of the drawing current. Once the pen has rested, the stage renders
// the drawing and uploads it together with the hash of the records it rendered. The server
// serves an image only while that hash matches its own document, so a late or lost upload can
// make a fetch wait, but it can never make a fetch return the wrong drawing.
//
// This module touches no browser API: rendering and uploading are passed in, which lets the
// simulator run it unchanged.

import { assert } from '../shared/assert'
import {
  render_delay_ms,
  upload_attempts_count_max,
  upload_retry_delay_ms,
} from '../shared/constants'
import { document_hash, shapes_count, type DocumentRecord } from '../shared/document_hash'
import type { Time, TimerHandle } from '../shared/time'

export type UploaderIO = {
  readonly time: Time
  records(): readonly DocumentRecord[]
  render(signal: AbortSignal): Promise<Uint8Array | null>
  upload(hash: string, bytes: Uint8Array): Promise<boolean>

  // Resolves when rendering would cost the person nothing they would see. The drawing is
  // read only after it, so what changes meanwhile is in this render, not the next.
  quiet?(): Promise<void>
}

export type DrawingUploader = {
  change_notify(): void
  online_notify(): void
  stop(): void
}

type Outcome = 'uploaded' | 'nothing_to_draw' | 'changed_meanwhile' | 'failed'

type Upload =
  | { phase: 'idle' | 'quiet' | 'stopped' }
  | { phase: 'scheduled'; timer: TimerHandle }
  | { phase: 'rendering'; job: AbortController }

export function drawing_uploader_create(
  io: UploaderIO,
  initial_image_hash?: string,
): DrawingUploader {
  let state: Upload = { phase: 'idle' }
  let attempts_count = 0

  function schedule(delay_ms: number): void {
    assert(state.phase === 'idle' || state.phase === 'scheduled', 'one render at a time')
    if (state.phase === 'scheduled') io.time.timeout_clear(state.timer)
    const timer = io.time.timeout_set(() => {
      if (state.phase === 'scheduled' && state.timer === timer) void cycle()
    }, delay_ms)
    state = { phase: 'scheduled', timer }
  }

  const stopped = (): boolean => state.phase === 'stopped'
  async function cycle(): Promise<void> {
    state = { phase: 'quiet' }
    if (io.quiet) await io.quiet()
    if (stopped()) return

    // Edits during quiet are part of this job. Edits after it begins belong
    // to the next job, even when Undo restores the same document hash.
    const job = new AbortController()
    state = { phase: 'rendering', job }
    const outcome = await attempt(io, initial_image_hash, job.signal)
    initial_image_hash = undefined
    if (stopped()) return

    state = { phase: 'idle' }
    if (job.signal.aborted || outcome === 'changed_meanwhile') {
      schedule(render_delay_ms)
    } else if (outcome === 'failed') {
      attempts_count += 1
      if (attempts_count < upload_attempts_count_max) schedule(upload_retry_delay_ms)
    } else {
      attempts_count = 0
    }
    assert(attempts_count <= upload_attempts_count_max, 'retries are bounded')
  }

  return {
    change_notify() {
      if (state.phase === 'stopped') return
      attempts_count = 0
      if (state.phase === 'rendering') return state.job.abort()
      if (state.phase !== 'quiet') schedule(render_delay_ms)
    },
    online_notify() {
      if (state.phase === 'stopped' || attempts_count === 0) return
      attempts_count = 0
      if (state.phase === 'idle') schedule(render_delay_ms)
    },
    stop() {
      const was = state
      state = { phase: 'stopped' }
      if (was.phase === 'scheduled') io.time.timeout_clear(was.timer)
      if (was.phase === 'rendering') was.job.abort()
    },
  }
}

// One render and one upload. The hash is taken before rendering and checked after, so an
// image is only ever sent under the hash of the records it actually shows.
async function attempt(
  io: UploaderIO,
  initial_image_hash: string | undefined,
  signal: AbortSignal,
): Promise<Outcome> {
  const records = io.records()
  if (shapes_count(records) === 0) return 'nothing_to_draw'
  const hash = document_hash(records)

  // A current image already exists for this exact document. This hint applies only on open,
  // never to a later edit that happens to restore the initial hash.
  if (hash === initial_image_hash) return 'uploaded'

  let bytes: Uint8Array | null
  try {
    bytes = await io.render(signal)
  } catch {
    return 'failed'
  }
  // An edit and Undo during rendering can restore the hash without restoring the pixels.
  if (signal.aborted) return 'changed_meanwhile'
  if (bytes === null) return 'failed'
  if (document_hash(io.records()) !== hash) return 'changed_meanwhile'

  try {
    return (await io.upload(hash, bytes)) ? 'uploaded' : 'failed'
  } catch {
    return 'failed'
  }
}
