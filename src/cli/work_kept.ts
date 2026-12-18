// The binding identifies the host's place on one board. A successor in that place reads
// everything the host handed over, including answers whose acknowledgement was lost.
import path from 'node:path'
import { AssertionError } from '../shared/assert'
import { event_message_valid, reply_size_bytes_max, turn_valid } from '../shared/whiteboard'
import { file_replace } from '../server/storage'
import { work_kept_max, type WorkKept, type WorkStore } from './agent_host_core'
import { private_text } from './whiteboard_file'

export { work_kept_file } from '../server/agent_sleep'

// Quotes, backslashes and line breaks double in JSON. The remainder holds ids and field names.
const work_bytes_max = work_kept_max * (2 * reply_size_bytes_max + 256)
const answer_fields = ['kind', 'id', 'state', 'message', 'turn']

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
          const { answer } = one
          if (Object.keys(one).length !== (answer === undefined ? 1 : 2)) return []
          if (answer === undefined) continue

          if (answer?.kind !== 'ack' || answer.id !== id) return []
          const { state, message, turn } = answer
          if (state !== 'updated' && state !== 'failed') return []
          if (!event_message_valid(state, message)) return []
          if (Object.keys(answer).some(k => !answer_fields.includes(k))) return []
          if (turn === undefined) continue
          if (!turn_valid(turn) || turn.part === 'active') return []
          if (turn.part === 'carried' && state !== 'updated') return []
          if (turn.part === 'stopped' && state !== 'failed') return []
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
