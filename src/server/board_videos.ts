// The videos one board keeps: files named by the sha256 of their bytes, sent ahead of the
// messages that name them, or to be shown on the canvas. A video stays while an open request
// names it or a video shape shows it, and goes when the last such request ends (`BoardEvents`)
// unless the canvas shows it. One that nothing names goes a day after it came: it was sent
// ahead of a message that never went, or for a shape since deleted. So does anything left half
// arrived by a crash. A board keeps a bounded amount in all, counting what is still arriving.

import { pdf_hash, pdf_head, pdf_type } from '../shared/artifact'
import { assert } from '../shared/assert'
import { canvas_video_hash } from '../shared/canvas_video'
import { shape_shows_media } from '../shared/multiplayer'
import {
  video_container,
  video_hash_pattern,
  video_unsent_ms_max,
  video_uploads_max,
  videos_bytes_max,
  type VideoKept,
} from '../shared/chat_video'
import type { Time } from '../shared/time'
import { video_part_pattern, type Disk, type VideoFile, type VideoUpload } from './storage'

function retention(age_ms: number) {
  assert(Number.isSafeInteger(age_ms), 'a video ages in whole milliseconds')
  return age_ms < video_unsent_ms_max ? 'grace' : 'eligible'
}

type Age = { readonly modified_ms: number; readonly started: number }

const ages_by_directory = new Map<string, Map<string, Age>>()
const ages_by_disk = new WeakMap<Disk, Map<string, Age>>()

export class BoardVideos {
  private readonly ages: Map<string, Age>

  constructor(
    private readonly disk: Disk,
    private readonly time: Time,

    // The videos the board's open requests name, or its canvas shows, by hash.
    private readonly named: () => ReadonlySet<string>,
  ) {
    const directory = disk.board_directory?.()
    assert(directory === undefined || directory.length > 0, 'a board directory is named')
    let ages = directory === undefined ? ages_by_disk.get(disk) : ages_by_directory.get(directory)

    if (ages === undefined) {
      ages = new Map()
      if (directory === undefined) ages_by_disk.set(disk, ages)
      else ages_by_directory.set(directory, ages)
    }

    this.ages = ages
  }

  private steady_now(): number {
    const steady = this.time.steady_ms?.() ?? this.time.elapsed_ms?.() ?? this.time.now_ms()
    assert(Number.isSafeInteger(steady), 'a video ages on a whole clock')
    assert(steady >= 0, 'a video ages forward')
    return steady
  }

  private age_started(file: VideoFile, steady_ms: number): number {
    const known = this.ages.get(file.name)
    if (known !== undefined && known.modified_ms === file.modified_ms) return known.started

    assert(Number.isFinite(file.modified_ms), 'a saved video has a date')
    const now_ms = this.time.now_ms()
    assert(Number.isSafeInteger(now_ms), 'the clock supplies whole milliseconds')
    const wall_ms = Math.max(0, Math.floor(now_ms - file.modified_ms))
    const started = steady_ms - Math.min(wall_ms, video_unsent_ms_max)
    assert(Number.isSafeInteger(started), 'a video starts aging at a whole millisecond')
    assert(started <= steady_ms, 'a video cannot start aging in the future')
    assert(started >= steady_ms - video_unsent_ms_max, 'a recovered video is at most a day old')
    this.ages.set(file.name, { modified_ms: file.modified_ms, started })
    return started
  }

  // Lets go of what has waited past its day with no open request naming it. Returns how many.
  sweep(keep_hash?: string): number {
    const named = this.named()
    const files = new Set<string>()
    const steady_ms = this.steady_now()
    let removed = 0

    for (const file of this.disk.video_files()) {
      files.add(file.name)
      const started = this.age_started(file, steady_ms)
      if (file.name === keep_hash || named.has(file.name)) continue
      if (retention(steady_ms - started) !== 'eligible') continue

      this.disk.video_remove(file.name)
      this.ages.delete(file.name)
      removed += 1
    }

    for (const name of this.ages.keys()) {
      if (!files.has(name)) this.ages.delete(name)
    }

    assert(removed >= 0, 'a sweep never adds a video')
    assert(removed <= files.size, 'a sweep removes only videos it saw')
    return removed
  }

  // What the board holds of whole videos, in bytes. What is arriving is counted apart.
  bytes_kept(): number {
    const kept = this.disk.video_files().filter((file) => !video_part_pattern.test(file.name))
    const bytes = kept.reduce((total, file) => total + file.bytes, 0)
    assert(Number.isSafeInteger(bytes) && bytes >= 0, 'kept videos are counted in whole bytes')
    assert(kept.length <= bytes, 'a kept video has bytes')
    return bytes
  }

  // Whether the board holds this video whole: its file, of its size, in the container named.
  kept(video: VideoKept): boolean {
    assert(video.bytes > 0, 'a video has bytes')
    const file = this.disk.video_info(video.sha256)
    const same = file !== null && file.bytes === video.bytes
    assert(file === null || file.name === video.sha256, 'a video answers to its own name')
    return same && video_container(file.head) === video.type
  }

  // A video the board holds whole, as its name alone says: the canvas asks for one so.
  kept_named(hash: string): VideoKept | null {
    assert(video_hash_pattern.test(hash), 'a video is asked for by its sha256')
    const file = this.disk.video_info(hash)
    const type = file === null ? null : video_container(file.head)

    if (file === null || type === null) return null

    assert(file.name === hash, 'a video answers to its own name')
    return { type, bytes: file.bytes, sha256: hash }
  }

  // PDFs share the quota, atomic writes and expiry of videos, never their playback routes.
  pdf(hash: string) {
    assert(video_hash_pattern.test(hash), 'a PDF is addressed by hash')
    const file = this.disk.video_info(hash)
    if (!file || !pdf_head(file.head)) return null
    assert(file.name === hash, 'the file answers to its own hash')
    return { type: pdf_type, bytes: file.bytes, sha256: hash } as const
  }

  // The bytes of a video the board holds whole, to be read as they are sent.
  async blob(video: Pick<VideoKept, 'bytes' | 'sha256'>): Promise<Blob | null> {
    assert(video.bytes > 0, 'a video has bytes')
    const file = this.disk.video_info(video.sha256)

    if (file === null || file.bytes !== video.bytes) return null

    const blob = await this.disk.video_blob(video.sha256)
    assert(blob === null || blob.size === video.bytes, 'the bytes served are the bytes kept')
    return blob
  }

  // A new partial for a video that has been given room (`video_admit`).
  upload(): Promise<VideoUpload> {
    assert(arriving_count > 0, 'a video arrives only once it has room')
    assert(arriving_count <= video_uploads_max, 'uploads are bounded')
    return this.disk.video_upload(this.time.now_ms())
  }

  // A whole video is kept under its hash, dated when it is kept, and the board then lets go of
  // anything that has waited past its day.
  async keep(upload: VideoUpload, sha256: string, signal?: AbortSignal): Promise<void> {
    assert(video_hash_pattern.test(sha256), 'a video is kept under its sha256')
    await upload.keep(sha256, this.time.now_ms(), signal, () => this.time.now_ms())
    if (signal?.aborted) return
    const kept = this.disk.video_info(sha256)
    assert(kept !== null, 'a kept video is on disk')
    this.ages.set(sha256, { modified_ms: kept.modified_ms, started: this.steady_now() })
    this.sweep(sha256)
    assert(this.disk.video_info(sha256) !== null, 'a kept video stays at least until swept')
  }
}

type Named = {
  readonly typeName?: unknown
  readonly type?: unknown
  readonly props?: unknown
  readonly meta?: unknown
}

// The videos that video shapes among these records show, by hash.
export function videos_shown_named(records: Iterable<Named | null>): Set<string> {
  const named = new Set<string>()

  for (const record of records) {
    if (record === null || record.typeName !== 'shape' || !shape_shows_media(record)) continue
    const hash = pdf_hash(record) ?? canvas_video_hash(record)
    if (hash !== null) named.add(hash)
  }

  assert([...named].every((hash) => video_hash_pattern.test(hash)), 'names are hashes')
  return named
}

// The videos arriving now, across every board, with the room each board has promised them.
// Held in memory: a restart ends every upload, and what it left is swept.
const arriving = new Map<string, number>()
let arriving_count = 0

// Room for a video of these bytes on this board, to be given back when it has arrived or
// failed to; or why there is none. A full board first lets go of what has waited its day.
export function video_admit(
  session: string,
  videos: BoardVideos,
  bytes: number,
): 'busy' | 'full' | (() => void) {
  assert(Number.isSafeInteger(bytes) && bytes > 0, 'a video arriving has a size')
  assert(arriving_count <= video_uploads_max, 'uploads are bounded')

  if (arriving_count === video_uploads_max) return 'busy'

  const promised = arriving.get(session) ?? 0
  const room = () => videos.bytes_kept() + promised + bytes <= videos_bytes_max

  if (!room() && (videos.sweep() === 0 || !room())) return 'full'

  arriving_count += 1
  arriving.set(session, promised + bytes)
  let phase: 'admitted' | 'released' = 'admitted'
  return () => {
    assert(phase === 'admitted', 'room is given back once')
    phase = 'released'
    arriving_count -= 1
    const left = (arriving.get(session) ?? 0) - bytes
    assert(left >= 0, 'only reserved bytes are released')

    if (left > 0) arriving.set(session, left)
    else arriving.delete(session)
  }
}
