// The client's live view of the shared to-do store (`/api/todos`). Uses a single shared
// long-poll loop while mounted and `todos` is switched on, so Home and Project pages stay in
// sync across iPad, phone, and Mac. Never polls when the `todos` flag is off.

import { useSyncExternalStore } from 'react'
import { feed_readers, use_feed } from './feed_readers'
import { path_todos, todos_state_valid, type TodoItem, type TodoState } from '../shared/todos'
import { page_write } from './page_generation'
import { held_fetch } from './held_fetch'
import { kept_json, kept_read, kept_write } from './kept'
import { kept_look } from './kept_page'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

type Feed =
  | { phase: 'closed'; state: null }
  // Not answered yet: what this device kept of the last answer, if anything.
  | { phase: 'loading'; state: TodoState | null }
  | { phase: 'current'; state: TodoState }
  | { phase: 'offline'; state: TodoState | null }
  // The computer answered in a way this page is too old to read: what it shows is not the latest.
  | { phase: 'behind'; state: TodoState | null }
  | { phase: 'failed'; state: TodoState | null; problem: string }

export type TodosSnapshot = {
  readonly state: TodoState | null
  readonly loaded: boolean
  readonly offline: boolean
  readonly behind: boolean
  readonly closed: boolean
  readonly problem: string | null
}

const request_timeout_ms = 15_000
const retry_delay_ms = 3_000

const state_kept = (text: string): TodoState | null => {
  const value = kept_json(text)
  return todos_state_valid(value) ? value : null
}
let snapshot: Feed = { phase: 'loading', state: kept_read('todos', state_kept) }
const listeners = new Set<() => void>()
let controller: AbortController | null = null

function publish(next: Feed): void {
  snapshot = next
  if (next.phase === 'current') kept_write('todos', JSON.stringify(next.state))
  if (next.phase === 'closed') kept_write('todos', '')
  for (const listener of listeners) listener()
}

const retired_epochs_max = 16
const retired_epochs = new Set<string>()

function retire_epoch(epoch: string | undefined): void {
  if (epoch === undefined) return
  retired_epochs.add(epoch)
  if (retired_epochs.size > retired_epochs_max) {
    const oldest = retired_epochs.values().next().value
    if (oldest !== undefined) retired_epochs.delete(oldest)
  }
}

function state_accept(next: TodoState, since_epoch: string | undefined): boolean {
  const current = snapshot.phase === 'loading' ? null : snapshot.state
  if (next.epoch !== undefined && retired_epochs.has(next.epoch)) return false
  if (current !== null) {
    if (current.epoch !== undefined && next.epoch === undefined) return false
    if (current.epoch !== next.epoch) {
      if (current.epoch !== since_epoch) return false
      retire_epoch(current.epoch)
      return true
    }
    if (next.version < current.version) return false
  } else if (snapshot.phase === 'loading' && snapshot.state?.epoch !== next.epoch) {
    retire_epoch(snapshot.state?.epoch)
  }
  return true
}

function state_parse(raw: unknown): TodoState | null {
  return todos_state_valid(raw) ? raw : null
}

export function todos_read(since: number | null, gone: AbortSignal, epoch?: string) {
  const query =
    since === null ? '' : epoch !== undefined ? `?since=${since}&epoch=${epoch}` : `?since=${since}`
  const signal = signal_within(request_timeout_ms, gone)
  const ask = since === null ? poll_fetch : held_fetch
  return ask(path_todos + query, { cache: 'no-store', signal })
}

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible'

async function poll_loop(): Promise<void> {
  while (readers.count() > 0 && visible()) {
    const abort = new AbortController()
    controller = abort
    const since = snapshot.phase === 'current' ? snapshot.state.version : null
    const since_epoch = snapshot.state?.epoch
    try {
      const response = await todos_read(since, abort.signal, since_epoch)
      if (abort.signal.aborted) return
      if (response.status === 404) {
        const refusal = (await response.json().catch(() => null)) as { code?: unknown } | null
        if (abort.signal.aborted) return
        if (refusal?.code === 'feature_off') {
          publish({ phase: 'closed', state: null })
          return
        }
      } else if (response.status === 401 || response.status === 403) {
        publish({ phase: 'closed', state: null })
        return
      } else if (!response.ok) {
        const refusal = (await response.json().catch(() => null)) as {
          code?: unknown
          message?: unknown
        } | null
        if (abort.signal.aborted) return
        if (refusal?.code === 'storage_failure' && typeof refusal.message === 'string') {
          publish({ phase: 'failed', state: snapshot.state, problem: refusal.message })
          await delay(retry_delay_ms, abort.signal)
          if (abort.signal.aborted) return
          continue
        }
      }
      if (response.ok) {
        const body = (await response.json()) as Record<string, unknown>
        if (abort.signal.aborted) return
        if (body.unchanged !== true) {
          const state = state_parse(body)
          if (state === null) {
            // Asked again at once, a page that cannot read the answer would never stop asking.
            publish({ phase: 'behind', state: snapshot.state })
            kept_look()
            await delay(retry_delay_ms, abort.signal)
            if (abort.signal.aborted) return
            continue
          }
          if (!state_accept(state, since_epoch)) {
            await delay(retry_delay_ms, abort.signal)
            if (abort.signal.aborted) return
            continue
          }
          publish({ phase: 'current', state })
        }
        if (abort.signal.aborted) return
        continue
      }
    } catch {
      if (abort.signal.aborted) return
    }
    publish({ phase: 'offline', state: snapshot.state })
    await delay(retry_delay_ms, abort.signal)
    if (abort.signal.aborted) return
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', done)
      resolve()
    }, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function stop_poll(): void {
  controller?.abort()
  controller = null
}

function restart_poll(): void {
  stop_poll()
  if (readers.count() > 0 && visible()) void poll_loop()
}

// Read while a page shows the list and is in sight; let go with the last.
const readers = feed_readers({ wake: restart_poll, rest: stop_poll, hidden: stop_poll })

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function use_todos(enabled: boolean): TodosSnapshot & { readonly retry: () => void } {
  const current = useSyncExternalStore(subscribe, () => snapshot)
  use_feed(readers, enabled)
  return {
    state: current.state,
    loaded: current.state !== null || !['loading', 'behind'].includes(current.phase),
    offline: current.phase === 'offline',
    behind: current.phase === 'behind',
    closed: current.phase === 'closed',
    problem: current.phase === 'failed' ? current.problem : null,
    retry: restart_poll,
  }
}

type MutationResult =
  | { readonly ok: true; readonly item?: TodoItem; readonly offer_mute?: boolean }
  | { readonly ok: false; readonly message: string }

async function post_action(payload: Record<string, unknown>): Promise<MutationResult> {
  const since_epoch = snapshot.state?.epoch
  try {
    const response = await page_write(path_todos, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(request_timeout_ms),
    })
    if (response.status === 401 || response.status === 403) {
      const refusal = (await response.json().catch(() => null)) as { message?: string } | null
      stop_poll()
      publish({ phase: 'closed', state: null })
      return { ok: false, message: refusal?.message ?? 'Could not save that change.' }
    }
    const body = (await response.json()) as {
      state?: unknown
      item?: TodoItem
      offer_mute?: boolean
      message?: string
    }
    if (!response.ok) {
      return { ok: false, message: body.message ?? 'Could not save that change.' }
    }
    const parsed = state_parse(body.state)
    if (parsed !== null) {
      if (state_accept(parsed, since_epoch)) publish({ phase: 'current', state: parsed })
      // Wake the long-poll with the new version.
      restart_poll()
    }
    return { ok: true, item: body.item, offer_mute: body.offer_mute === true }
  } catch {
    publish({ phase: 'offline', state: snapshot.state })
    return { ok: false, message: 'Could not reach your Mac.' }
  }
}

export const todo_keep = (id: string) => post_action({ action: 'keep', id })

export const todo_skip = (id: string) => post_action({ action: 'skip', id })

export const todo_delete = (id: string) => post_action({ action: 'delete', id })

export const todo_update = (patch: {
  id: string
  status?: 'open' | 'done'
  title?: string
  note?: string | null
  due_date?: string | null
  project?: string | null
}) => post_action({ action: 'update', ...patch })

export const todo_mute_board = (board: string, muted: boolean) =>
  post_action({ action: 'mute_board', board, muted })
