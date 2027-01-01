import path from 'node:path'
import { pdf_hash, pdf_head, pdf_type } from '../shared/artifact'
import { assert, AssertionError } from '../shared/assert'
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
import {
  StorageError, video_part_pattern, video_upload_bytes_active,
  type Disk, type VideoFile, type VideoUpload,
} from './storage'

function retention(age_ms: number) {
  assert(Number.isSafeInteger(age_ms), 'a video ages in whole milliseconds')
  return age_ms < video_unsent_ms_max ? 'grace' : 'eligible'
}

type Age = { readonly modified_ms: number; readonly started: number }

const ages_by_directory = new Map<string, Map<string, Age>>()
const ages_by_disk = new WeakMap<Disk, Map<string, Age>>()

export class BoardVideos {
  private readonly ages: Map<string, Age>
  private readonly upload_key: string | object
  private readonly keeps = new Map<string, { prior: boolean; active: number; done: number }>()

  constructor(
    private readonly disk: Disk,
    private readonly time: Time,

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
    this.upload_key = directory === undefined ? disk : path.resolve(directory)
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

  unexpired(): Set<string> {
    const steady_ms = this.steady_now()
    const files = this.disk.video_files()
    const recent = new Set<string>()

    for (const file of files) {
      if (!video_hash_pattern.test(file.name)) continue
      const started = this.age_started(file, steady_ms)
      if (retention(steady_ms - started) === 'grace') recent.add(file.name)
    }

    assert([...recent].every((hash) => video_hash_pattern.test(hash)), 'recent videos are hashes')
    assert(recent.size <= files.length, 'recent videos are kept files')
    return recent
  }

  sized(bytes: number): boolean {
    assert(Number.isSafeInteger(bytes) && bytes > 0, 'a video has a bounded size')
    const kept = this.disk.video_files().filter((file) => !video_part_pattern.test(file.name))
    const found = kept.some((file) => file.bytes === bytes)
    assert(!found || bytes <= videos_bytes_max, 'a kept video fits the board allowance')
    return found
  }

  bytes_kept(): number {
    const kept = this.disk.video_files().filter((file) => !video_part_pattern.test(file.name))
    const bytes = kept.reduce((total, file) => total + file.bytes, 0)
    assert(Number.isSafeInteger(bytes) && bytes >= 0, 'kept videos are counted in whole bytes')
    assert(kept.length <= bytes, 'a kept video has bytes')
    return bytes
  }

  partial_bytes(): number {
    const partials = this.disk.video_files().filter((file) => video_part_pattern.test(file.name))
    const total = partials.reduce((sum, file) => sum + file.bytes, 0)
    const active = Math.min(total, video_upload_bytes_active(this.upload_key))
    const bytes = total - active
    assert(Number.isSafeInteger(bytes) && bytes >= 0, 'leftover partial videos are whole bytes')
    assert(active <= total, 'active uploads are covered by partial files')
    return bytes
  }

  kept(video: VideoKept): boolean {
    assert(video.bytes > 0, 'a video has bytes')
    const file = this.disk.video_info(video.sha256)
    const same = file !== null && file.bytes === video.bytes
    assert(file === null || file.name === video.sha256, 'a video answers to its own name')
    return same && video_container(file.head) === video.type
  }

  kept_named(hash: string): VideoKept | null {
    assert(video_hash_pattern.test(hash), 'a video is asked for by its sha256')
    const file = this.disk.video_info(hash)
    const type = file === null ? null : video_container(file.head)

    if (file === null || type === null) return null

    assert(file.name === hash, 'a video answers to its own name')
    return { type, bytes: file.bytes, sha256: hash }
  }

  pdf(hash: string) {
    assert(video_hash_pattern.test(hash), 'a PDF is addressed by hash')
    const file = this.disk.video_info(hash)
    if (!file || !pdf_head(file.head)) return null
    assert(file.name === hash, 'the file answers to its own hash')
    return { type: pdf_type, bytes: file.bytes, sha256: hash } as const
  }

  async blob(video: Pick<VideoKept, 'bytes' | 'sha256'>): Promise<Blob | null> {
    assert(video.bytes > 0, 'a video has bytes')
    const file = this.disk.video_info(video.sha256)

    if (file === null || file.bytes !== video.bytes) return null

    const blob = await this.disk.video_blob(video.sha256)
    assert(blob === null || blob.size === video.bytes, 'the bytes served are the bytes kept')
    return blob
  }

  upload(): Promise<VideoUpload> {
    assert(arriving_count > 0, 'a video arrives only once it has room')
    assert(arriving_count <= video_uploads_max, 'uploads are bounded')
    return this.disk.video_upload(this.time.now_ms())
  }

  async keep(upload: VideoUpload, sha256: string, signal?: AbortSignal): Promise<void> {
    assert(video_hash_pattern.test(sha256), 'a video is kept under its sha256')
    let wave = this.keeps.get(sha256)
    if (wave === undefined) {
      wave = { prior: this.disk.video_info(sha256) !== null, active: 0, done: 0 }
      this.keeps.set(sha256, wave)
    }
    wave.active += 1
    let kept = false
    let uploaded = false
    try {
      await upload.keep(sha256, this.time.now_ms(), signal, () => this.time.now_ms())
      if (signal?.aborted) return
      uploaded = true
      const info = this.disk.video_info(sha256)
      if (info === null) throw new StorageError('The kept video is no longer on disk.')
      this.ages.set(sha256, { modified_ms: info.modified_ms, started: this.steady_now() })
      try {
        this.sweep(sha256)
      } catch (error) {
        if (error instanceof AssertionError) throw error
        assert(this.disk.video_info(sha256) !== null, 'a kept video stays after a failed sweep')
      }
      assert(this.disk.video_info(sha256) !== null, 'a kept video stays at least until swept')
      kept = true
    } finally {
      wave.active -= 1
      if (kept) wave.done += 1
      if (wave.active === 0) {
        this.keeps.delete(sha256)
        if (!kept && uploaded && !wave.prior && wave.done === 0) this.disk.video_remove(sha256)
      }
    }
  }
}

type Named = {
  readonly typeName?: unknown
  readonly type?: unknown
  readonly props?: unknown
  readonly meta?: unknown
}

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

const arriving = new Map<string, number>()
let arriving_count = 0

export function video_admit(
  session: string,
  videos: BoardVideos,
  bytes: number,
): 'busy' | 'full' | (() => void) {
  assert(Number.isSafeInteger(bytes) && bytes > 0, 'a video arriving has a size')
  assert(arriving_count <= video_uploads_max, 'uploads are bounded')

  if (arriving_count === video_uploads_max) return 'busy'

  const promised = arriving.get(session) ?? 0
  const room = () =>
    videos.bytes_kept() + promised + videos.partial_bytes() + bytes <= videos_bytes_max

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

export function video_admit_existing(session: string, bytes: number): 'busy' | (() => void) {
  assert(Number.isSafeInteger(bytes) && bytes > 0, 'a re-upload has a size')
  assert(arriving_count <= video_uploads_max, 'uploads are bounded')

  if (arriving_count === video_uploads_max) return 'busy'

  const promised = arriving.get(session) ?? 0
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
