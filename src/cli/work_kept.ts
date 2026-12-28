// The binding identifies the host's place on one board. A successor in that place reads
// everything the host handed over, including answers whose acknowledgement was lost.
import path from 'node:path'
import { AssertionError } from '../shared/assert'
import { event_message_valid, reply_size_bytes_max, turn_fits } from '../shared/whiteboard'
import { file_replace } from '../server/storage'
import { cuts_max, work_kept_max, type WorkKept, type WorkStore } from './agent_host_core'
import { private_text } from './whiteboard_file'

export { work_kept_file } from '../server/agent_sleep'

// Quotes, backslashes and line breaks double in JSON. The remainder holds ids and field names.
const work_bytes_max = work_kept_max * (2 * reply_size_bytes_max + 512)
const answer_fields = ['kind', 'id', 'state', 'message', 'turn', 'rebind']

type ParsedWork = {
  readonly kept: readonly WorkKept[]
  readonly cuts: Readonly<Record<string, number>>
}

function cuts_read(value: unknown): Readonly<Record<string, number>> | null {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  const cuts = value as Record<string, unknown>
  const ids = Object.keys(cuts)
  if (ids.length > work_kept_max) return null
  for (const id of ids) {
    const count = cuts[id]
    if (!/^[0-9a-f-]{36}$/u.test(id)) return null
    if (!(Number.isSafeInteger(count) && (count as number) >= 0 &&
      (count as number) <= cuts_max)) return null
  }
  return cuts as Record<string, number>
}

function work_read(file: string): ParsedWork {
  const empty: ParsedWork = { kept: [], cuts: {} }
  try {
    const raw: unknown = JSON.parse(private_text(file, false, work_bytes_max))
    const wrapped = !Array.isArray(raw)
    if (wrapped && (raw === null || typeof raw !== 'object')) return empty
    const box = wrapped ? raw as { kept?: unknown; cuts?: unknown } : null
    if (box !== null && Object.keys(box).some((key) => key !== 'kept' && key !== 'cuts')) {
      return empty
    }
    const kept: unknown = box === null ? raw : box.kept
    if (!Array.isArray(kept) || kept.length > work_kept_max) return empty

    const ids = new Set<string>()
    for (const one of kept as WorkKept[]) {
      const id = one?.id
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/u.test(id) || ids.has(id)) return empty
      ids.add(id)
      const { answer, cut, paused } = one
      const fields = 1 + Number(answer !== undefined) + Number(cut !== undefined) +
        Number(paused !== undefined)
      if (Object.keys(one).length !== fields || fields > 3) return empty
      if (answer !== undefined && fields > 2) return empty
      if (cut !== undefined && !(Number.isSafeInteger(cut) && cut >= 0 && cut <= cuts_max)) {
        return empty
      }
      if (paused !== undefined && (paused !== true || cut === undefined)) return empty
      if (answer === undefined) continue

      if (answer?.kind !== 'ack' || answer.id !== id) return empty
      const { state, message, turn, rebind } = answer
      if (state !== 'updated' && state !== 'failed') return empty
      if (!event_message_valid(state, message)) return empty
      if (Object.keys(answer).some(k => !answer_fields.includes(k))) return empty
      if (turn !== undefined && !turn_fits(turn, state)) return empty
      if (rebind !== undefined && rebind !== true) return empty
    }
    const cuts = box === null ? {} : cuts_read(box.cuts)
    return cuts === null ? empty : { kept: kept as WorkKept[], cuts }
  } catch (error) {
    if (error instanceof AssertionError) throw error
    return empty
  }
}

export function work_store(file: string): WorkStore {
  return {
    read: () => work_read(file).kept,
    read_cuts: () => work_read(file).cuts,
    write(kept, cuts = {}) {
      const stored = kept.slice(-work_kept_max)
      const ids = new Set(stored.map(({ id }) => id))
      const entries = Object.entries(cuts)
        .filter(([id, count]) => count > 0 && ids.has(id))
        .slice(-work_kept_max)
      const saved = entries.length === 0
        ? stored
        : { kept: stored, cuts: Object.fromEntries(entries) }
      const bytes = Buffer.from(JSON.stringify(saved))
      file_replace(path.dirname(file), path.basename(file), bytes)
    },
  }
}
