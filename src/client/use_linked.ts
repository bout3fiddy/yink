// One bounded status request at a time. Losing the connection preserves the last known state.
import { useEffect, useState } from 'react'
import { board_query } from '../shared/board_session'
import { chat_poll_interval_ms, path_status } from '../shared/constants'
import { signal_within } from './signal_within'
import { board_poll } from './held_fetch'

const request_timeout_ms = 5000

export function linked_read(session: string, gone: AbortSignal) {
  return board_poll(`${path_status}?${board_query(session)}`, {
    redirect: 'error',
    cache: 'no-store',
    signal: signal_within(request_timeout_ms, gone),
  })
}

export function use_linked(session: string): boolean {
  return use_linked_known(session) === true
}

// Whether the board has an agent linked, or null until the board has first said.
export function use_linked_known(session: string | null): boolean | null {
  const [known, known_set] = useState<{ session: string; linked: boolean } | null>(null)
  useEffect(() => {
    if (session === null) return
    let stopped = false
    let timer = 0
    let last: boolean | null = null
    const gone = new AbortController()
    const poll = async () => {
      try {
        if (!document.hidden) {
          const response = await linked_read(session, gone.signal)
          const status = response.ok ? await response.json() : null

          if (
            !stopped &&
            status?.session === session &&
            typeof status.linked === 'boolean' &&
            status.linked !== last
          ) {
            last = status.linked
            known_set({ session, linked: status.linked })
          }
        }
      } catch {
        // Retry at the ordinary polling interval when the Mac is back.
      }

      if (!stopped) timer = window.setTimeout(() => void poll(), chat_poll_interval_ms)
    }
    void poll()
    // A board left gives up its question and clears its remembered status.
    return () => {
      stopped = true
      window.clearTimeout(timer)
      gone.abort()
      if (last !== null) known_set((current) => (current?.session === session ? null : current))
    }
  }, [session])
  return known?.session === session ? known.linked : null
}
