// Whether the board's home is open, and on which board. Its name in the top strip opens it
// (top_strip_view.tsx), a board chosen from a list opens on it (app.tsx), and the board draws
// it (board_home.tsx): parts of the page apart, so it is said here, once. It is open on one
// board at a time. An agent pressed opens its board on its page instead (agent_open.ts).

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

// The board `session` is left: its home closes, unless another board's is already open.
export function board_home_close(session: string): void {
  assert(board_id_pattern.test(session), 'a home is a board’s')

  if (open_on === session) board_home_set(null)
}

// A board opened for its chat or a place on it opens on its page, not its home: said before it is
// chosen, since Home chooses only once its sheet has gone (page_sheets.tsx). Null lets go of it.
let held: string | null = null

export function board_home_hold(session: string | null): void {
  assert(session === null || board_id_pattern.test(session), 'a home is a board’s')
  held = session
}

// A board chosen from a list opens on its home, unless it was held to its page.
export function board_home_chosen(session: string): void {
  const page = held === session
  held = null
  board_home_set(page ? null : session)
}

// The board whose home is open, if any.
export function board_home_open_on(): string | null {
  return open_on
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Whether the home of `session` is open now.
export function use_board_home(session: string | null): boolean {
  const on = useSyncExternalStore(subscribe, board_home_open_on, board_home_open_on)
  return session !== null && on === session
}
