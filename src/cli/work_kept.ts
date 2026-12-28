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
const work_bytes_max = work_kept_max * (2 * reply_size_bytes_max + 256)
const answer_fields = ['kind', 'id', 'state', 'message', 'turn', 'rebind']

export function work_store(file: string): WorkStore {
  return {
    read() {
      try {
        const kept: unknown = JSON.parse(private_text(file, false, work_bytes_max))
        if (!Array.isArray(kept) || kept.length > work_kept_max) return []

        const ids = new Set<string>()
        for (const one of kept as WorkKept[]) {
          const id = one?.id
          if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/u.test(id) || ids.has(id)) return []
          ids.add(id)
          const { answer, cut, paused } = one
          const fields = 1 + Number(answer !== undefined) + Number(cut !== undefined) +
            Number(paused !== undefined)
          if (Object.keys(one).length !== fields || fields > 3) return []
          if (answer !== undefined && fields > 2) return []
          if (cut !== undefined && !(Number.isSafeInteger(cut) && cut >= 0 && cut <= cuts_max)) {
            return []
          }
          if (paused !== undefined && (paused !== true || cut === undefined)) return []
          if (answer === undefined) continue

          if (answer?.kind !== 'ack' || answer.id !== id) return []
          const { state, message, turn, rebind } = answer
          if (state !== 'updated' && state !== 'failed') return []
          if (!event_message_valid(state, message)) return []
          if (Object.keys(answer).some(k => !answer_fields.includes(k))) return []
          if (turn !== undefined && !turn_fits(turn, state)) return []
          if (rebind !== undefined && rebind !== true) return []
        }
        return kept
      } catch (error) {
        if (error instanceof AssertionError) throw error
        return []
      }
    },
    write(kept) {
      const bytes = Buffer.from(JSON.stringify(kept.slice(-work_kept_max)))
      file_replace(path.dirname(file), path.basename(file), bytes)
    },
  }
}
