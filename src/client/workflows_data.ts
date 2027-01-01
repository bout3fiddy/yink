import { useSyncExternalStore } from 'react'
import { feed_readers, use_feed } from './feed_readers'
import { held_fetch } from './held_fetch'
import { use_one_write } from './one_write'
import {
  path_workflows,
  workflows_state_valid,
  type Run,
  type WorkflowState,
  type WorkflowThinking,
} from '../shared/workflows'
import { page_write } from './page_generation'
import { kept_json, kept_read, kept_write } from './kept'
import { kept_look } from './kept_page'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

type Feed =
  | { phase: 'closed'; state: null }
  | { phase: 'loading'; state: WorkflowState | null }
  | { phase: 'current'; state: WorkflowState }
  | { phase: 'offline'; state: WorkflowState | null }
  | { phase: 'behind'; state: WorkflowState | null }
  | { phase: 'failed'; state: WorkflowState | null; problem: string }

export type WorkflowsSnapshot = {
  readonly state: WorkflowState | null
  readonly loaded: boolean
  readonly offline: boolean
  readonly behind: boolean
  readonly problem: string | null
}

const request_timeout_ms = 15_000

const read_soon_ms = 250
const read_every_ms = 4_000

const state_kept = (text: string): WorkflowState | null => {
  const value = kept_json(text)
  return workflows_state_valid(value) ? value : null
}
let feed: Feed = { phase: 'loading', state: kept_read('workflows', state_kept) }
const listeners = new Set<() => void>()
let timer: number | null = null
let reading: AbortController | null = null

const pending_plays = new Map<string, string>()

function settle_plays(state: WorkflowState): void {
  if (pending_plays.size === 0) return
  for (const run of state.runs) {
    if (!run.cause.startsWith('play:')) continue
    if (pending_plays.get(run.workflow) === run.cause.slice(5)) pending_plays.delete(run.workflow)
  }
}

function publish(next: Feed): void {
  feed = next
  if (next.state !== null) settle_plays(next.state)
  if (next.phase === 'current') kept_write('workflows', JSON.stringify(next.state))
  if (next.phase === 'closed') kept_write('workflows', '')
  for (const listener of listeners) listener()
}

function workflows_ask(since: number | null, gone: AbortSignal): Promise<Response> {
  const query = since === null ? '' : `?since=${since}`
  const ask = since === null ? poll_fetch : held_fetch
  const signal = signal_within(request_timeout_ms, gone)
  return ask(path_workflows + query, { cache: 'no-store', signal })
}

async function read_once(): Promise<number | null> {
  reading?.abort()
  const owner = new AbortController()
  reading = owner
  const asked_ms = performance.now()
  const since = feed.phase === 'current' ? feed.state.version : null
  const quiet = () => Math.max(read_soon_ms, read_every_ms - (performance.now() - asked_ms))
  try {
    const response = await workflows_ask(since, owner.signal)

    if (owner.signal.aborted) return null

    if (response.status === 404) {
      const refusal = (await response.json().catch(() => null)) as { code?: unknown } | null
      if (refusal?.code === 'feature_off') {
        publish({ phase: 'closed', state: null })
        return read_every_ms
      }
    } else if (response.status === 403) {
      publish({ phase: 'closed', state: null })
      return read_every_ms
    } else if (!response.ok) {
      const refusal = (await response.json().catch(() => null)) as {
        code?: unknown
        message?: unknown
      } | null
      if (owner.signal.aborted) return null
      if (refusal?.code === 'storage_failure' && typeof refusal.message === 'string') {
        publish({ phase: 'failed', state: feed.state, problem: refusal.message })
        return read_every_ms
      }
      publish({ phase: 'offline', state: feed.state })
      return read_every_ms
    }

    const body: unknown = response.ok ? await response.json() : null

    if (owner.signal.aborted) return null

    if (since !== null && unchanged_since(body, since)) return quiet()

    if (workflows_state_valid(body)) {
      if (feed.phase === 'current' && feed.state.version === body.version) return quiet()

      publish({ phase: 'current', state: body })
      return read_soon_ms
    }

    if (response.ok) {
      publish({ phase: 'behind', state: feed.state })
      kept_look()
      return read_every_ms
    }
  } catch {
    if (owner.signal.aborted) return null
  }
  publish({ phase: 'offline', state: feed.state })
  return read_every_ms
}

const unchanged_since = (body: unknown, since: number): boolean => {
  const said = body as { unchanged?: unknown; version?: unknown } | null
  return said?.unchanged === true && said.version === since
}

function schedule(ms: number): void {
  if (timer !== null) window.clearTimeout(timer)

  timer = null

  if (readers.count() === 0 || document.visibilityState !== 'visible') return

  timer = window.setTimeout(() => {
    timer = null
    read_now()
  }, ms)
}

const read_now = () => void read_once().then((ms) => ms !== null && schedule(ms))

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const readers = feed_readers({
  wake: read_now,
  rest: () => {
    reading?.abort()
    schedule(read_every_ms)
  },
  hidden: () => schedule(read_every_ms),
})

export function use_workflows(enabled: boolean): WorkflowsSnapshot & { retry: () => void } {
  const current = useSyncExternalStore(subscribe, () => feed)
  use_feed(readers, enabled)
  return {
    state: current.state,
    loaded: current.state !== null || !['loading', 'behind'].includes(current.phase),
    offline: current.phase === 'offline',
    behind: current.phase === 'behind',
    problem: current.phase === 'failed' ? current.problem : null,
    retry: read_now,
  }
}

export type WorkflowWrite =
  | { readonly ok: true; readonly run?: Run }
  | { readonly ok: false; readonly code: string | null; readonly message: string }

async function workflow_post(
  payload: Record<string, unknown>,
  on_reply?: (status: number, parsed: boolean) => void,
): Promise<WorkflowWrite> {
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
    on_reply?.(response.status, body !== null)

    if (!response.ok) {
      const message = body?.message ?? 'Could not save that change.'
      return { ok: false, code: body?.code ?? null, message }
    }

    if (
      feed.phase !== 'closed' &&
      workflows_state_valid(body?.state) &&
      (feed.state === null || body.state.version >= feed.state.version)
    ) {
      publish({ phase: 'current', state: body.state })
    }
    read_now()

    return { ok: true, ...(body?.run && { run: body.run }) }
  } catch {
    return { ok: false, code: null, message: 'Could not reach your Mac.' }
  }
}

export type ScheduleAsked = {
  readonly days: readonly number[]
  readonly minute: number
  readonly also?: readonly number[]
  readonly from: string | null
  readonly until: string | null
  readonly done: boolean
  readonly on: boolean
}

function play_key(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export const workflow_play = async (id: string): Promise<WorkflowWrite> => {
  const key = pending_plays.get(id) ?? play_key()
  pending_plays.set(id, key)
  const settle = (status: number, parsed: boolean) => {
    const decided = (status >= 400 && status < 500) || (status < 400 && parsed)
    if (decided && pending_plays.get(id) === key) pending_plays.delete(id)
  }
  return workflow_post({ action: 'play', id, key }, settle)
}

export const workflow_stop = async (run: string) => {
  const stopped = await workflow_post({ action: 'stop', run })
  read_now()
  return stopped
}

const version_sent = () =>
  feed.phase === 'current' && feed.state !== null ? feed.state.version : undefined

const workflow_change_post = (payload: Record<string, unknown>) =>
  workflow_post({ ...payload, action: 'change', version: version_sent() })

export const workflow_schedule = (id: string, schedule: ScheduleAsked) =>
  workflow_change_post({ id, schedule })

export const workflow_scheduled = (id: string, on: boolean) =>
  workflow_change_post({ id, scheduled: on })

export const workflow_thinking = (id: string, thinking: WorkflowThinking | null) =>
  workflow_change_post({ id, thinking })

export const workflow_fallback = (id: string, fallback: WorkflowThinking | null) =>
  workflow_change_post({ id, fallback })

export const workflow_remove = (id: string) => workflow_post({ action: 'remove', id })

export const use_write = (key?: string) => use_one_write(key)
