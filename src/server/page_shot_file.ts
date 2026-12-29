// One optional file per board, written only on an orderly close. Home and sync
// never wait for it on open. The board and page names live inside the checksum.
// A read still goes through PageShots' live hash and PNG checks.
import { assert, AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { document_hash_pattern } from '../shared/constants'
import { page_shot_bytes_max, page_shots_count_max } from '../shared/page_shots'
import { page_id_pattern } from '../shared/take'
import {
  envelope_decode, envelope_encode, previews_bytes_max, StorageError, type Disk,
} from './storage'

export type Shot = { readonly hash: string; readonly bytes: Uint8Array }
export type ShotFile = { disk: Pick<Disk, 'read' | 'write_atomic'>; session: string }

// The board can regenerate its pictures after a damaged file or a full disk.
// Programming errors and a simulated process crash still interrupt the operation.
function optional(error: unknown) {
  if (error instanceof AssertionError) throw error
  if (error instanceof StorageError) return
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (error instanceof Error && typeof code === 'string' && /^E(?:RR_FS_)?[A-Z]+$/.test(code)) {
    return
  }
  throw error
}

export function shots_save({ disk, session }: ShotFile, shots: ReadonlyMap<string, Shot>) {
  assert(board_id_pattern.test(session), 'a known board')
  assert(shots.size <= page_shots_count_max, 'at most one picture per page')
  const parts: Uint8Array[] = [Buffer.from(session + '\n')]
  let size = parts[0]!.length
  for (const [page, { hash, bytes }] of shots) {
    assert(page_id_pattern.test(page) && document_hash_pattern.test(hash), 'a named picture')
    assert(bytes.length > 0 && bytes.length <= page_shot_bytes_max, 'a page-sized picture')
    const header = Buffer.from([page, hash, bytes.length].join(' ') + '\n')
    if (size + header.length + bytes.length > previews_bytes_max) continue
    size += header.length + bytes.length
    parts.push(header, bytes)
  }
  assert(size <= previews_bytes_max, 'the board fits its saved picture budget')
  assert(parts.length % 2 === 1, 'each picture follows its own header')
  const payload = Buffer.concat(parts, size)
  const file = envelope_encode({ kind: 'previews', label: '1', payload })
  assert(file.length > payload.length, 'the pictures are saved behind their checksum')
  try {
    disk.write_atomic('pages.cache', file)
  } catch (error) {
    optional(error)
  }
}

export function shots_read({ disk, session }: ShotFile): ReadonlyMap<string, Shot> {
  assert(board_id_pattern.test(session), 'the reader belongs to one board')
  const empty = new Map<string, Shot>()
  let bytes
  try {
    bytes = disk.read('pages.cache')
  } catch (error) {
    optional(error)
    return empty
  }
  if (!bytes) return empty
  const decoded = envelope_decode(bytes, 'previews')
  if (!decoded.ok || decoded.envelope.label !== '1') return empty
  const { payload } = decoded.envelope
  if (payload.length > previews_bytes_max) return empty
  const data = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)
  const prefix = session + '\n'
  if (data.toString('latin1', 0, prefix.length) !== prefix) return empty
  const pictures = new Map<string, Shot>()
  // A page id is at most 133 bytes, a hash 16, and the size six digits.
  for (let at = prefix.length; at < data.length;) {
    if (pictures.size >= page_shots_count_max) return empty
    const end = data.subarray(at, at + 160).indexOf(10)
    if (end < 0) return empty
    const fields = data.toString('latin1', at, at + end).split(' ')
    const [page, hash, size] = fields
    if (fields.length !== 3 || !page || !hash || !size) return empty
    if (!page_id_pattern.test(page) || !document_hash_pattern.test(hash)) return empty
    if (pictures.has(page) || !/^[1-9][0-9]{0,5}$/.test(size)) return empty
    at += end + 1
    const count = Number(size)
    if (count > page_shot_bytes_max || at + count > data.length) return empty
    pictures.set(page, { hash, bytes: payload.slice(at, at + count) })
    at += count
  }
  assert(pictures.size <= page_shots_count_max, 'a bounded file of separate pictures')
  return pictures
}
