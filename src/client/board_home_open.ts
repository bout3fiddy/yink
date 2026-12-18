// Whether the board's home is open, and on which board. Its name in the top strip opens it
// (top_strip_view.tsx) and the board draws it (board_home.tsx): two parts of the page apart,
// so it is said here, once. It is open on one board at a time; any other board opens on its
// canvas, as a board always has.

import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'

let open_on: string | null = null
const listeners = new Set<() => void>()

export function board_home_set(session: string | null): void {
  assert(session === null || board_id_pattern.test(session), 'a home is a board’s')

  if (open_on === session) return

  open_on = session

  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Whether the home of `session` is open now.
export function use_board_home(session: string | null): boolean {
  const on = useSyncExternalStore(subscribe, () => open_on)
  return session !== null && on === session
}
