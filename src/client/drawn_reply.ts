import { createContext } from 'react'
import { assert } from '../shared/assert'
import type { DrawnReplied } from '../shared/drawn_asks'
import type { AsideOutcome } from './chat_state'
import { kept_refused } from './kept'

export type DrawnTold = DrawnReplied & { readonly when: string }
export type DrawnReply = {
  readonly text: string
  readonly key: string
  readonly session: string | null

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
  if (kept_refused()) return {}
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

export function drawn_kept(session: string, name: string): State | null {
  const kept = kept_all(session)
  const one = Object.hasOwn(kept, name) ? kept[name] : null
  return one !== null && typeof one === 'object' && !Array.isArray(one) ? (one as State) : null
}

export function drawn_keep(session: string, name: string, state: State): void {
  assert(name !== '', 'what is kept is of one visual')
  if (kept_refused()) return
  if (JSON.stringify(state).length > kept_length_max) return
  const { [name]: _, ...others } = kept_all(session)
  const next = [...Object.entries(others).slice(-(kept_max - 1)), [name, state] as const]
  try {
    window.localStorage.setItem(kept_key(session), JSON.stringify(Object.fromEntries(next)))
  } catch {
  }
}
