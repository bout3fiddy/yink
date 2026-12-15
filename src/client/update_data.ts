// Whether a newer release is out for this Mac, and the press that updates it (server
// http_update.ts). While it updates the board stops and starts again on the new version; the
// page asks until the board answers with that version, then loads it.

import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { page_write, reply_unused } from './page_generation'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

export type UpdateState = 'idle' | 'updating' | 'done' | 'failed'
export type Update = {
  readonly version: string
  readonly latest: string | null
  readonly refused: string | null
  readonly state: UpdateState
  readonly from: string | null
  readonly words: string | null
}

const path_update = '/api/update'
const request_timeout_ms = 15_000

// While the board restarts it does not answer for some seconds: asked again this often.
const updating_ask_ms = 2_000

const states: readonly UpdateState[] = ['idle', 'updating', 'done', 'failed']

function update_parse(value: Partial<Update> | null): Update | null {
  const whole =
    value !== null &&
    typeof value.version === 'string' &&
    (value.latest === null || typeof value.latest === 'string') &&
    (value.refused === null || typeof value.refused === 'string') &&
    states.includes(value.state as UpdateState)
  return whole ? ({ from: null, words: null, ...value } as Update) : null
}

export async function update_read(fresh: boolean, gone: AbortSignal): Promise<Update | null> {
  try {
    const signal = signal_within(request_timeout_ms, gone)
    const path = fresh ? `${path_update}?fresh=1` : path_update
    const response = await poll_fetch(path, { cache: 'no-store', signal })
    if (!response.ok) {
      reply_unused(response)
      return null
    }
    const result = await response.json()
    return signal.aborted ? null : update_parse(result)
  } catch {
    return null
  }
}

// The answer's own words when the Mac refuses; null when the update has started.
async function update_start(): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await page_write(path_update, { method: 'POST', signal })

    if (response.ok) {
      reply_unused(response)
      return null
    }

    const said = (await response.json().catch(() => null)) as { message?: unknown } | null
    return typeof said?.message === 'string' ? said.message : 'Not updated.'
  } catch {
    return 'Not updated: the computer did not answer.'
  }
}

// A newer release that this Mac can take: something waits on the person.
export function update_waits(update: Update | null): boolean {
  if (update === null || update.latest === null || update.refused !== null) return false

  return update.latest !== update.version && update.state !== 'updating'
}

// What Settings shows of updating, and the press that starts it. Once updating, it asks until
// the board answers on another version, then loads the page anew, the new version's.
export function use_update() {
  const [update, update_set] = useState<Update | null>(null)
  const [refusal, refusal_set] = useState<string | null>(null)

  const screen = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const here = new AbortController()
    screen.current = here
    void update_read(true, here.signal).then((read) => {
      if (!here.signal.aborted) update_set(read)
    })
    return () => {
      here.abort()
      screen.current = null
    }
  }, [])

  const updating = update?.state === 'updating'
  const before = update?.version ?? null

  useEffect(() => {
    if (!updating || before === null) return

    const run = new AbortController()
    let phase: 'waiting' | 'checking' | 'reloading' = 'waiting'
    const timer = window.setInterval(() => {
      if (phase !== 'waiting') return
      phase = 'checking'
      void update_read(false, run.signal).then((read) => {
        if (run.signal.aborted) return
        if (read && read.version !== before) {
          phase = 'reloading'
          window.location.reload()
          return
        }
        phase = 'waiting'
        if (read) update_set(read)
      })
    }, updating_ask_ms)
    return () => {
      run.abort()
      window.clearInterval(timer)
    }
  }, [updating, before])

  const start = useCallback(async () => {
    const here = screen.current
    if (!here) return
    refusal_set(null)
    const said = await update_start()
    if (here.signal.aborted) return

    if (said !== null) {
      refusal_set(said)
      return
    }

    const read = await update_read(false, here.signal)
    if (here.signal.aborted) return
    update_set((now) => read ?? (now === null ? now : { ...now, state: 'updating' }))
  }, [])
  return { update, refusal, start }
}

// Home and the list show the same dot. A completed answer belongs to this Mac
// while either stays visible. A pending read belongs only to its current visit.
export const UpdateWaiting = createContext(false)

export function use_update_waiting(visit: string | null): boolean {
  const [known, known_set] = useState<boolean | null>(null)
  useLayoutEffect(() => {
    if (visit === null) {
      known_set(null)
      return
    }
    if (known !== null) return

    const here = new AbortController()
    void update_read(false, here.signal).then((read) => {
      if (!here.signal.aborted && read !== null) known_set(update_waits(read))
    })
    return () => here.abort()
  }, [visit, known])
  return known ?? false
}
