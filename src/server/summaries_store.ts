import { assert } from '../shared/assert'
import { ask_message_prefix } from '../shared/board_asks'
import { board_id_pattern } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import { summary_of, summary_valid, type BoardSummary } from './board_summary'
import { envelope_decode, envelope_encode, summaries_bytes_max, type Disk } from './storage'

const file_name = 'summaries.state'

type Kept = { readonly version: 1; readonly boards: Readonly<Record<string, BoardSummary>> }

export function summaries_read(disk: Disk): Map<string, BoardSummary> {
  assert(typeof disk.read === 'function', 'summaries are read through the data directory')
  const kept = new Map<string, BoardSummary>()
  let bytes: Uint8Array | null

  try {
    bytes = disk.read(file_name)
  } catch {
    return kept
  }

  if (bytes === null || bytes.byteLength > summaries_bytes_max) return kept

  const decoded = envelope_decode(bytes, 'summaries')
  if (!decoded.ok) return kept

  let parsed: unknown

  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    return kept
  }

  const { version, boards } = (parsed ?? {}) as Partial<Kept>
  if (version !== 1 || boards === null || typeof boards !== 'object') return kept

  for (const [id, summary] of Object.entries(boards).slice(0, board_sessions_count_max)) {
    if (board_id_pattern.test(id) && summary_valid(summary) && summary_of(summary, id)) {
      kept.set(id, summary)
    }
  }

  assert(kept.size <= board_sessions_count_max, 'one summary a listed board at most')
  return kept
}

function summary_kept(summary: BoardSummary): BoardSummary {
  if (!summary.asks.some((ask) => ask.id.startsWith(ask_message_prefix))) return summary

  return {
    ...summary,
    asks: summary.asks.filter((ask) => !ask.id.startsWith(ask_message_prefix)),
  }
}

export function summaries_write(disk: Disk, summaries: ReadonlyMap<string, BoardSummary>): void {
  assert(summaries.size <= board_sessions_count_max, 'one summary a listed board at most')
  assert([...summaries.keys()].every((id) => board_id_pattern.test(id)), 'kept by board')
  const boards = [...summaries].map(([id, summary]) => [id, summary_kept(summary)] as const)
  const kept: Kept = { version: 1, boards: Object.fromEntries(boards) }
  const payload = new TextEncoder().encode(JSON.stringify(kept))
  const bytes = envelope_encode({ kind: 'summaries', label: '-', payload })
  assert(bytes.byteLength > payload.byteLength, 'the kept summaries are sealed in an envelope')

  if (bytes.byteLength > summaries_bytes_max) {
    const none = new TextEncoder().encode(JSON.stringify({ version: 1, boards: {} }))
    disk.write_atomic(file_name, envelope_encode({ kind: 'summaries', label: '-', payload: none }))
    return
  }

  disk.write_atomic(file_name, bytes)
}
