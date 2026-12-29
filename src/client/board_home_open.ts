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

export function board_home_close(session: string): void {
  assert(board_id_pattern.test(session), 'a home is a board’s')

  if (open_on === session) board_home_set(null)
}

let held: string | null = null

export function board_home_hold(session: string | null): void {
  assert(session === null || board_id_pattern.test(session), 'a home is a board’s')
  held = session
}

export function board_home_chosen(session: string): void {
  const page = held === session
  held = null
  board_home_set(page ? null : session)
}

export function board_home_open_on(): string | null {
  return open_on
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function use_board_home(session: string | null): boolean {
  const on = useSyncExternalStore(subscribe, board_home_open_on, board_home_open_on)
  return session !== null && on === session
}
