// The person's asks a board keeps past its last 64 requests (`events.state` holds only those),
// so Home counts a whole week and draws two (board_asks.ts). An ask is kept here when the board
// lets its request go, as one line: its name, who had it, where and when. Its words, steps and
// answer go with the request.

import { assert } from '../shared/assert'
import {
  ask_kept,
  ask_kept_valid,
  asks_kept_max,
  type AskKept,
} from '../shared/board_asks'
import { title_saved } from '../shared/agent_marks'
import { workflow_id_pattern } from '../shared/workflows'
import { board_name_saved } from '../shared/board_session'
import { page_name_saved, page_name_stored_valid } from '../shared/page_name'
import type { BoardEvent } from '../shared/whiteboard'
import {
  asks_kept_bytes_max,
  envelope_decode,
  envelope_encode,
  StorageError,
  type Disk,
} from './storage'

const file = 'asks.state'

// What was saved, checked whole. Never there before the first ask ended.
export function asks_kept_read(disk: Disk): readonly AskKept[] {
  const bytes = disk.read(file)

  if (bytes === null) return []

  if (bytes.length > asks_kept_bytes_max) throw new StorageError('Oversized asks file.')

  const decoded = envelope_decode(bytes, 'asks')

  if (!decoded.ok) throw new StorageError('Damaged asks file.')

  let saved: unknown

  try {
    saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError('Asks file is not JSON.')
  }

  const asks = (saved as { asks?: unknown } | null)?.asks

  if (!Array.isArray(asks) || asks.length > asks_kept_max) {
    throw new StorageError('Asks file holds an ask that is not one.')
  }

  const kept = asks.map(ask_kept_saved)

  if (!kept.every(ask_kept_valid)) throw new StorageError('Asks file holds an ask that is not one.')

  if (new Set(kept.map((ask) => ask.id)).size !== kept.length) {
    throw new StorageError('Asks file holds an ask twice.')
  }

  const ids = (saved as { workflow_ids?: unknown } | null)?.workflow_ids
  const restored = ids !== null && typeof ids === 'object' && !Array.isArray(ids)
    ? kept.map((ask) => {
      const id = (ids as Record<string, unknown>)[ask.id]
      return ask.workflow_id === undefined && typeof id === 'string' && workflow_id_pattern.test(id)
        ? { ...ask, workflow_id: id }
        : ask
    })
    : kept
  assert(restored.every(ask_kept_valid), 'a kept workflow id is read back')
  assert(kept.length <= asks_kept_max, 'what is read is bounded')
  return restored
}

const refused_marks = /[\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/gu

function ask_kept_saved(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const kept = value as Partial<AskKept>
  const cleaned = { ...kept }
  if (typeof kept.who === 'string') {
    const who = board_name_saved(kept.who, 64)
    assert(who === null || who.length <= kept.who.length, 'cleaning only removes refused signs')
    cleaned.who = who === null || who.length === 0 ? null : who
  }
  if (typeof kept.title === 'string') cleaned.title = title_saved(kept.title) ?? 'A drawing'
  if (kept.workflow_id !== undefined && !workflow_id_pattern.test(kept.workflow_id)) {
    delete cleaned.workflow_id
  }
  if (typeof kept.page_name === 'string') {
    const stored = kept.page_name.replace(refused_marks, '')
    const page = page_name_stored_valid(stored) ? stored : page_name_saved(stored)
    cleaned.page_name = kept.page === null ? null : page
  }
  return cleaned
}

// The asks kept with one more the board has let go of, in place of any it kept of it before:
// the newest `asks_kept_max`, newest first.
export function asks_kept_add(kept: readonly AskKept[], event: BoardEvent): readonly AskKept[] {
  assert(kept.length <= asks_kept_max, 'a board keeps a bounded history')
  if (event.agent_sent === true || event.guest_name !== undefined) return kept
  const added = ask_kept(event)
  const next = [added, ...kept.filter((one) => one.id !== added.id)]
    .sort((a, b) => b.at_ms - a.at_ms)
    .slice(0, asks_kept_max)
  assert(next.length <= asks_kept_max, 'the oldest go first')
  assert(new Set(next.map((one) => one.id)).size === next.length, 'each ask is kept once')
  return next
}

export function asks_kept_write(disk: Disk, kept: readonly AskKept[]): void {
  assert(kept.length > 0 && kept.length <= asks_kept_max, 'a board keeps a bounded history')
  assert(kept.every(ask_kept_valid), 'a kept ask is whole')
  const lines = kept.map(({ who_id: _, workflow_id: __, ...line }) => line)
  const workflow_ids = Object.fromEntries(
    kept.flatMap((one) => one.workflow_id === undefined ? [] : [[one.id, one.workflow_id]]),
  )
  assert(lines.every(ask_kept_valid), 'what is written is read back')
  const saved = Object.keys(workflow_ids).length > 0
    ? { asks: lines, workflow_ids }
    : { asks: lines }
  const payload = new TextEncoder().encode(JSON.stringify(saved))
  assert(payload.length <= asks_kept_bytes_max - 1024, 'the asks fit their file')
  disk.write_atomic(file, envelope_encode({ kind: 'asks', label: '-', payload }))
}
