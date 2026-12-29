// One bounded JSON state in one file of the data directory, replaced atomically on each change:
// the pattern of the to-do and follow stores, for stores that need nothing more.

import { assert } from '../shared/assert'
import {
  envelope_decode,
  envelope_encode,
  StorageError,
  type Disk,
  type EnvelopeKind,
} from './storage'
import type { FileName } from './storage'
import { workflows_saved } from '../shared/workflows'

export type StateFile<T> = {
  readonly name: FileName
  readonly kind: EnvelopeKind
  readonly bytes_max: number
  readonly valid: (value: unknown) => value is T
  readonly clean?: (value: unknown) => unknown
}

// Null when there is no file. A file that is too large, damaged or not valid is a StorageError:
// the caller decides whether to start again or to stop and keep it to be looked at.
export function state_file_read<T>(disk: Disk, file: StateFile<T>): T | null {
  assert(file.bytes_max > 0, 'a state file is bounded')
  assert(file.name.endsWith('.state'), 'a state file is named for it')
  const bytes = disk.read(file.name)

  if (bytes === null) return null

  if (bytes.byteLength > file.bytes_max) throw new StorageError(`Oversized ${file.name}.`)

  const decoded = envelope_decode(bytes, file.kind)

  if (!decoded.ok) throw new StorageError(`Damaged ${file.name}: ${decoded.reason}.`)

  let parsed: unknown

  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError(`${file.name} is not JSON.`)
  }

  const cleaned = file.clean === undefined ? parsed : file.clean(parsed)
  if (!file.valid(cleaned)) throw new StorageError(`${file.name} holds what it may not.`)

  return cleaned
}

export function state_file_write<T>(disk: Disk, file: StateFile<T>, state: T): void {
  assert(file.valid(state), 'only a valid state reaches the disk')
  const saved = file.kind === 'workflows' ? workflows_saved(state) : state
  const payload = new TextEncoder().encode(JSON.stringify(saved))
  const bytes = envelope_encode({ kind: file.kind, label: '-', payload })

  if (bytes.byteLength > file.bytes_max) throw new StorageError(`${file.name} is full.`)

  assert(bytes.byteLength > payload.byteLength, 'the state is written in its envelope')
  disk.write_atomic(file.name, bytes)
}
