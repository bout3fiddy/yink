// The page's view of the workflows the computer keeps (`/api/workflows`, behind the flag
// `workflows`): one shared read every few seconds while a page that shows them is open and the
// page is in sight, and at once after a change made here. Never read while the flag is off.
// Changes are written as the to-do's are, with the board's generation (page_generation.ts).

import { useSyncExternalStore } from 'react'
import { feed_readers, use_feed } from './feed_readers'
import { use_one_write } from './one_write'
import {
  path_workflows,
  workflows_state_valid,
  type Run,
  type WorkflowState,
  type WorkflowThinking,
} from '../shared/workflows'
import { page_write } from './page_generation'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

type Feed =
  | { phase: 'loading' | 'closed'; state: null }
  | { phase: 'current'; state: WorkflowState }
  | { phase: 'offline'; state: WorkflowState | null }

export type WorkflowsSnapshot = {
  readonly state: WorkflowState | null
  readonly loaded: boolean
  readonly offline: boolean
}

const request_timeout_ms = 15_000

// Runs end while the tab is open: read again this often, a few hundred bytes each time.
const read_every_ms = 4_000

let feed: Feed = { phase: 'loading', state: null }
const listeners = new Set<() => void>()
let timer: number | null = null
let reading: AbortController | null = null

function publish(next: Feed): void {
  feed = next
  for (const listener of listeners) listener()
}

async function read_once(): Promise<void> {
  reading?.abort()
  const owner = new AbortController()
  reading = owner
  try {
    const signal = signal_within(request_timeout_ms, owner.signal)
    const response = await poll_fetch(path_workflows, { cache: 'no-store', signal })

    if (owner.signal.aborted) return

    if (response.status === 404) return publish({ phase: 'closed', state: null })

    const body: unknown = response.ok ? await response.json() : null

    if (owner.signal.aborted) return

    if (workflows_state_valid(body)) {
      if (feed.phase !== 'current' || feed.state.version !== body.version) {
        publish({ phase: 'current', state: body })
      }
      return
    }
  } catch {
    if (owner.signal.aborted) return
  }
  publish({ phase: 'offline', state: feed.state })
}

function schedule(): void {
  if (timer !== null) window.clearTimeout(timer)

  timer = null

  if (readers.count() === 0 || document.visibilityState !== 'visible') return

  timer = window.setTimeout(() => {
    timer = null
    void read_once().finally(schedule)
  }, read_every_ms)
}

const read_now = () => void read_once().finally(schedule)

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Read while a page shows them and is in sight; out of sight, not until it is back.
const readers = feed_readers({
  wake: read_now,
  rest: () => {
    reading?.abort()
    schedule()
  },
  hidden: schedule,
})

export function use_workflows(enabled: boolean): WorkflowsSnapshot & { retry: () => void } {
  const current = useSyncExternalStore(subscribe, () => feed)
  use_feed(readers, enabled)
  return {
    state: current.state,
    loaded: current.phase !== 'loading',
    offline: current.phase === 'offline',
    retry: read_now,
  }
}

export type WorkflowWrite =
  | { readonly ok: true; readonly run?: Run }
  | { readonly ok: false; readonly code: string | null; readonly message: string }

async function workflow_post(payload: Record<string, unknown>): Promise<WorkflowWrite> {
  try {
    const response = await page_write(path_workflows, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(request_timeout_ms),
    })
    const body = (await response.json().catch(() => null)) as {
      state?: unknown
      run?: Run
      code?: string
      message?: string
    } | null

    if (!response.ok) {
      const message = body?.message ?? 'Could not save that change.'
      return { ok: false, code: body?.code ?? null, message }
    }

    if (workflows_state_valid(body?.state)) publish({ phase: 'current', state: body.state })
    else read_now()

    return { ok: true, ...(body?.run && { run: body.run }) }
  } catch {
    return { ok: false, code: null, message: 'Could not reach your Mac.' }
  }
}

// What the page asks of a workflow. Play takes a key of its own each press: the same key would
// be the same run.
export type ScheduleAsked = {
  readonly days: readonly number[]
  readonly minute: number
  readonly from: string | null
  readonly until: string | null
  readonly on: boolean
}

export const workflow_play = (id: string) =>
  workflow_post({ action: 'play', id, key: crypto.randomUUID() })

export const workflow_stop = async (run: string) => {
  const stopped = await workflow_post({ action: 'stop', run })
  read_now()
  return stopped
}

// The schedule's settings, as asked: its days, time, window, and whether it is on.
export const workflow_schedule = (id: string, schedule: ScheduleAsked) =>
  workflow_post({ action: 'change', id, schedule })

// The schedule switched on or off, its settings kept for when it is on again.
export const workflow_scheduled = (id: string, on: boolean) =>
  workflow_post({ action: 'change', id, scheduled: on })

// The model and level a fresh agent runs it with, or null for the board's agents.
export const workflow_thinking = (id: string, thinking: WorkflowThinking | null) =>
  workflow_post({ action: 'change', id, thinking })

export const workflow_remove = (id: string) => workflow_post({ action: 'remove', id })

// One write at a time, as a to-do's sheet writes (one_write.ts): a refusal goes once what it
// was said of changes.
export const use_write = (key?: string) => use_one_write(key)
