// The pictures one board keeps: PNG files named by the sha256 of their bytes, a bounded number
// of them and a bounded size in all. A picture is on disk before anyone is told its name.
// Bytes that are not a PNG are refused and nothing changes. A saved picture that no longer
// matches its name stops the board from opening: its bytes are someone's work, not to guess at.

import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { assert } from '../shared/assert'
import {
  picture_bytes_max,
  picture_edge_max,
  picture_hash_of,
  picture_hash_pattern,
  picture_pixels_max,
  pictures_bytes_max,
  pictures_count_max,
  type Picture,
} from '../shared/board_picture'
import { shape_shows_media } from '../shared/multiplayer'
import { picture_ages_of, StorageError, type Disk } from './storage'
import { time_real, type Time } from '../shared/time'

const png_signature = 0x89504e470d0a1a0an
const picture_unused_ms_max = 24 * 60 * 60 * 1000
const png_chunks_max = 4096

// The bit depths each PNG colour type allows.
const png_depths: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
}

// The size of a PNG whose every chunk is whole and checks out, or null. The pixels are not
// decoded here: a browser does that, in an image element, where a bad stream shows nothing.
export function png_measure(
  bytes: Uint8Array,
  bytes_max = picture_bytes_max,
): { width: number; height: number } | null {
  assert(bytes instanceof Uint8Array, 'a picture is offered as bytes')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (data.length < 57 || data.length > bytes_max) return null

  if (data.readBigUInt64BE() !== png_signature || data.readUInt32BE(8) !== 13) return null

  if (data.toString('latin1', 12, 16) !== 'IHDR') return null

  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  const depths = png_depths[data[25]!]

  if (!depths?.includes(data[24]!) || data[26] !== 0 || data[27] !== 0 || data[28]! > 1) {
    return null
  }

  if (width < 1 || height < 1 || width > picture_edge_max || height > picture_edge_max) return null

  if (width * height > picture_pixels_max || !png_chunks_whole(data)) return null

  assert(Number.isInteger(width) && Number.isInteger(height), 'a picture has whole sides')
  return { width, height }
}

// Every chunk is in bounds with its checksum, pixel data is there, and the file ends at IEND.
function png_chunks_whole(data: Buffer): boolean {
  assert(data.length >= 57, 'the header was read first')
  assert(data.readUInt32BE(8) === 13, 'the first chunk is a whole header')
  let drawn = false

  for (let at = 8, n = 0; n < png_chunks_max; n++) {
    if (data.length - at < 12) return false

    const length = data.readUInt32BE(at)
    const tail = at + 8 + length

    if (tail + 4 > data.length) return false

    const type = data.toString('latin1', at + 4, at + 8)

    if (!/^[A-Za-z]{4}$/.test(type) || (type === 'IHDR') !== (at === 8)) return false

    if (crc32(data.subarray(at + 4, tail)) !== data.readUInt32BE(tail)) return false

    if (type === 'IDAT') drawn ||= length > 0

    if (type === 'IEND') return drawn && length === 0 && tail + 4 === data.length

    at = tail + 4
  }

  return false
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export type PicturePut = Picture | 'not_png' | 'full' | 'page_full'

export class BoardPictures {
  private stale = false

  private constructor(
    private readonly disk: Disk,
    private readonly time: Time,
    private known: Map<string, Picture>,
    private deadlines: Map<string, number>,
  ) {}

  // The cache may not outlive an unconfirmed disk change: read what is really there.
  private reload(): void {
    this.stale = true
    const fresh = BoardPictures.open(this.disk, this.time)
    const ages = picture_ages_of(this.disk)

    for (const hash of [...ages.keys()]) {
      if (!fresh.known.has(hash)) ages.delete(hash)
    }

    this.known = fresh.known
    this.deadlines = fresh.deadlines
    this.stale = false
    assert(this.known.size <= pictures_count_max, 'pictures are bounded in number')
    assert(bytes_of(this.known) <= pictures_bytes_max, 'pictures are bounded in size')
  }

  // Every saved picture is read and checked against its name before the board opens.
  static open(disk: Disk, time: Time = time_real): BoardPictures {
    const known = new Map<string, Picture>()
    const deadlines = new Map<string, number>()
    const ages = picture_ages_of(disk)
    const now_elapsed_ms = time.elapsed_ms()
    const now_ms = time.now_ms()

    for (const hash of disk.picture_hashes().sort()) {
      assert(picture_hash_pattern.test(hash), 'a disk lists pictures by their names')
      const bytes = disk.picture_read(hash)
      const size = bytes && sha256(bytes) === hash ? png_measure(bytes) : null

      if (bytes === null || size === null) throw new StorageError(`Picture ${hash} is damaged.`)

      known.set(hash, { hash, ...size, bytes: bytes.byteLength })
      const dated = disk.picture_modified_ms?.(hash) ?? 0
      const age = ages.get(hash)

      if (age !== undefined && age.modified_ms > 0 &&
          (dated === 0 || dated === age.modified_ms)) {
        deadlines.set(hash, age.started + picture_unused_ms_max)
      } else {
        const at = dated > 0 ? dated : age?.modified_ms ?? 0

        if (at > 0) {
          const left_ms = picture_unused_ms_max - Math.max(0, now_ms - at)
          const given_ms = left_ms > 0
            ? left_ms
            : Math.max(0, picture_unused_ms_max - now_elapsed_ms)
          const deadline = now_elapsed_ms + given_ms
          ages.set(hash, { modified_ms: at, started: deadline - picture_unused_ms_max })
          deadlines.set(hash, deadline)
        }
      }
    }

    if (known.size > pictures_count_max || bytes_of(known) > pictures_bytes_max) {
      throw new StorageError('The board holds more pictures than it can.')
    }

    assert(known.size <= pictures_count_max, 'pictures are bounded in number')
    assert(bytes_of(known) <= pictures_bytes_max, 'pictures are bounded in size')
    return new BoardPictures(disk, time, known, deadlines)
  }

  // A repeated picture can be taken even at capacity.
  private vacancy(hash: string, bytes: number): Picture | 'new' | 'full' {
    assert(picture_hash_pattern.test(hash), 'a measured picture is addressed by hash')
    const kept = this.known.get(hash)
    if (kept) return kept
    assert(bytes > 0 && bytes <= picture_bytes_max, 'a measured picture has bounded bytes')
    if (this.known.size >= pictures_count_max) return 'full'
    return bytes_of(this.known) + bytes > pictures_bytes_max ? 'full' : 'new'
  }

  // Keeping the same bytes twice keeps them once, and says the same name.
  put(
    bytes: Uint8Array,
    modified_ms = 0,
    confirm?: (picture: Picture) => void,
  ): PicturePut {
    assert(Number.isFinite(modified_ms), 'a picture is dated by a real time')
    const size = png_measure(bytes)
    if (size === null) return 'not_png'

    const hash = sha256(bytes)
    if (this.stale) this.reload()
    const vacancy = this.vacancy(hash, bytes.byteLength)

    if (vacancy !== 'new') {
      if (confirm !== undefined && typeof vacancy !== 'string') confirm(vacancy)
      return vacancy
    }

    const picture: Picture = { hash, ...size, bytes: bytes.byteLength }
    assert(!this.known.has(hash), 'only a new picture is written')

    try {
      this.disk.picture_write(hash, bytes, modified_ms)
    } catch (error) {
      this.stale = true
      try { this.disk.picture_remove(hash) } catch {}
      try { this.reload() } catch {}
      throw error
    }
    this.known.set(hash, picture)

    try {
      confirm?.(picture)
    } catch (error) {
      this.known.delete(hash)
      this.deadlines.delete(hash)
      picture_ages_of(this.disk).delete(hash)

      try {
        this.disk.picture_remove(hash)
      } catch {
        this.stale = true
        try { this.reload() } catch {}
        picture_ages_of(this.disk).delete(hash)
        this.deadlines.delete(hash)
      }
      throw error
    }

    if (modified_ms > 0) {
      const started = this.time.elapsed_ms()
      picture_ages_of(this.disk).set(hash, { modified_ms, started })
      this.deadlines.set(hash, started + picture_unused_ms_max)
    } else {
      picture_ages_of(this.disk).delete(hash)
    }
    assert(this.known.size <= pictures_count_max, 'pictures are bounded in number')
    assert(bytes_of(this.known) <= pictures_bytes_max, 'pictures are bounded in size')
    return picture
  }

  info(hash: string): Picture | null {
    assert(typeof hash === 'string', 'a picture is asked for by name')
    if (this.stale) this.reload()
    return this.known.get(hash) ?? null
  }

  read(hash: string): Uint8Array | null {
    if (this.stale) this.reload()
    const picture = this.known.get(hash)

    if (!picture) return null

    const bytes = this.disk.picture_read(hash)

    if (bytes === null || bytes.byteLength !== picture.bytes) {
      throw new StorageError(`Picture ${hash} is damaged.`)
    }

    assert(picture_hash_pattern.test(hash), 'a kept picture has a well-formed name')
    assert(bytes.byteLength > 0, 'a kept picture has bytes')
    return bytes
  }

  // Drop every picture the canvas no longer names. Returns how many went.
  keep(used: ReadonlySet<string>): number {
    if (this.stale) this.reload()
    const before = this.known.size
    const ages = picture_ages_of(this.disk)

    for (const hash of [...this.known.keys()]) {
      if (used.has(hash)) continue

      try {
        this.disk.picture_remove(hash)
      } catch (error) {
        this.stale = true
        try { this.reload() } catch {}
        throw error
      }
      ages.delete(hash)
      this.known.delete(hash)
      this.deadlines.delete(hash)
    }

    assert(this.known.size <= before, 'keeping never adds a picture')
    assert([...this.known.keys()].every((hash) => used.has(hash)), 'only named pictures stay')
    return before - this.known.size
  }

  unexpired(): Set<string> {
    if (this.stale) this.reload()
    const recent = new Set<string>()
    const now_elapsed_ms = this.time.elapsed_ms()

    for (const hash of this.known.keys()) {
      const deadline = this.deadlines.get(hash) ?? 0
      assert(Number.isFinite(deadline), 'a kept picture has a deadline')
      if (deadline > 0 && now_elapsed_ms < deadline) recent.add(hash)
    }

    assert(recent.size <= this.known.size, 'recent pictures are known')
    return recent
  }
}

type Named = {
  readonly typeName?: unknown
  readonly type?: unknown
  readonly props?: unknown
  readonly meta?: unknown
}

// The pictures that image shapes among these records name.
export function pictures_named(records: Iterable<Named | null>): Set<string> {
  const named = new Set<string>()

  for (const record of records) {
    if (record === null || record.typeName !== 'shape' || record.type !== 'image') continue
    if (!shape_shows_media(record)) continue

    const hash = picture_hash_of((record.props as { assetId?: unknown } | undefined)?.assetId)

    if (hash !== null) named.add(hash)
  }

  assert([...named].every((hash) => picture_hash_pattern.test(hash)), 'names are hashes')
  return named
}

type Placed = Named & { readonly id?: unknown; readonly parentId?: unknown }

// The pictures that image shapes on one page name, in a frame or a group as much as on it.
export function pictures_on_page(records: readonly (Placed | null)[], page: string): Set<string> {
  assert(page.startsWith('page:'), 'a page is named by its id')
  const parents = new Map<unknown, unknown>()

  for (const record of records) {
    if (record !== null && record.typeName === 'shape') parents.set(record.id, record.parentId)
  }

  const page_of = (id: unknown) => {
    let at = id

    for (let depth = 0; depth <= parents.size && parents.has(at); depth++) at = parents.get(at)

    return at
  }
  const shown = records.filter((record) => record !== null && page_of(record.id) === page)
  const named = pictures_named(shown)
  assert(named.size <= shown.length, 'a shape shows one picture')
  return named
}

function bytes_of(known: ReadonlyMap<string, Picture>): number {
  let total = 0

  for (const picture of known.values()) total += picture.bytes

  assert(total >= 0, 'a size is not negative')
  assert(Number.isSafeInteger(total), 'a size is a whole count of bytes')
  return total
}
