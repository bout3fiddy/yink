// What a visual in an answer may do beyond being looked at: send the person's reply to its
// question, once (formal/DrawnReply.tla), and keep on this device what they set in it until
// then, so a chat closed halfway through a form opens on the same form. Given by the chat or
// the sheet that shows the answer; without it a visual is only read.

import { createContext } from 'react'
import { assert } from '../shared/assert'
import type { DrawnReplied } from '../shared/drawn_asks'
import type { AsideOutcome } from './chat_state'

export type DrawnTold = DrawnReplied & { readonly when: string }
export type DrawnReply = {
  // The answer it is of, word for word, and the name the thread gives it.
  readonly text: string
  readonly key: string
  readonly session: string | null

  // Still being written, waiting on the person, answered, or let go by a message after it.
  readonly at: 'writing' | 'waits' | 'told' | 'closed'
  readonly told: DrawnTold | null
  readonly send: ((ask: string, said: string) => Promise<AsideOutcome>) | null
}

export const DrawnReplies = createContext<DrawnReply | null>(null)

type State = Record<string, unknown>
const kept_key = (session: string) => `yink.chat.drawn.${session}`
const kept_max = 8
const kept_length_max = 4_096

function kept_all(session: string): Record<string, unknown> {
  try {
    const text = window.localStorage.getItem(kept_key(session)) ?? '{}'
    const read: unknown = text.length > (kept_max + 1) * kept_length_max ? {} : JSON.parse(text)
    return read !== null && typeof read === 'object' && !Array.isArray(read)
      ? (read as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

// What was set in an answer's visual on this device, or null for nothing.
export function drawn_kept(session: string, name: string): State | null {
  const kept = kept_all(session)
  const one = Object.hasOwn(kept, name) ? kept[name] : null
  return one !== null && typeof one === 'object' && !Array.isArray(one) ? (one as State) : null
}

export function drawn_keep(session: string, name: string, state: State): void {
  assert(name !== '', 'what is kept is of one visual')
  if (JSON.stringify(state).length > kept_length_max) return
  const { [name]: _, ...others } = kept_all(session)
  const next = [...Object.entries(others).slice(-(kept_max - 1)), [name, state] as const]
  try {
    window.localStorage.setItem(kept_key(session), JSON.stringify(Object.fromEntries(next)))
  } catch {
    // Without storage it lasts as long as the page shows it.
  }
}
