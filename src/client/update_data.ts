// Whether a newer release is out for this Mac, and the press that updates it (server
// http_update.ts). While it updates the board stops and starts again on the new version; the
// page asks until the board answers with that version, then loads it.

import { createContext, useCallback, useRef, useState } from 'react'
import { use_visit, use_visible_visit } from './visit'
import { page_write, reply_unused } from './page_generation'
import { poll_fetch } from './poll_fetch'
import { reload_when_free } from './kept_page'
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

// A started update whose board never answers ends in failure after this long.
const updating_ms_max = 10 * 60_000
const updating_asks_max = updating_ms_max / updating_ask_ms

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

export function release_newer(version: string, than: string): boolean {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) return version !== than
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(than)) return version !== than
  const parts = version.split('.').map(Number)
  const other = than.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (parts[index] !== other[index]) return (parts[index] as number) > (other[index] as number)
  }
  return false
}

// A newer release that this Mac can take: something waits on the person.
export function update_waits(update: Update | null): boolean {
  if (update === null || update.latest === null || update.refused !== null) return false

  return release_newer(update.latest, update.version) && update.state !== 'updating'
}

function ask_update(
  here: AbortSignal,
  fresh: boolean,
  got: (read: Update) => void,
  missed: () => void,
) {
  let polls = 0
  let timer: number | null = null
  let asking = false
  const stop = () => {
    if (timer !== null) window.clearInterval(timer)
    timer = null
  }
  const ask = () => {
    if (asking || here.aborted) return
    asking = true
    void update_read(fresh, here).then((read) => {
      asking = false
      if (here.aborted) return
      if (read !== null) {
        stop()
        got(read)
        return
      }
      polls += 1
      if (polls >= updating_asks_max) {
        stop()
        missed()
        return
      }
      if (timer === null) timer = window.setInterval(ask, updating_ask_ms)
    })
  }
  ask()
  return stop
}

function use_update_read(
  attempt: number,
  screen: { current: AbortSignal | null },
  update_set: (read: Update) => void,
) {
  const [failed, failed_set] = useState(false)
  use_visible_visit((here) => {
    screen.current = here
    failed_set(false)
    const stop = ask_update(here, true, update_set, () => failed_set(true))
    return () => {
      stop()
      screen.current = null
    }
  }, [attempt])
  return failed
}

// What Settings shows of updating, and the press that starts it. Once updating, it asks until
// the board answers on another version, then loads the page anew, the new version's.
export function use_update() {
  const [update, update_set] = useState<Update | null>(null)
  const [refusal, refusal_set] = useState<string | null>(null)
  const [attempt, attempt_set] = useState(0)
  const screen = useRef<AbortSignal | null>(null)
  const check_failed = use_update_read(attempt, screen, update_set)

  const updating = update?.state === 'updating'
  const before = update?.version ?? null

  use_visit((run) => {
    if (!updating || before === null) return

    let phase: 'waiting' | 'checking' | 'reloading' = 'waiting'
    let polls = 0
    const timer = window.setInterval(() => {
      if (phase !== 'waiting') return
      phase = 'checking'
      void update_read(false, run).then((read) => {
        if (run.aborted) return
        if (read && read.version !== before) {
          phase = 'reloading'
          reload_when_free()
          return
        }
        polls += 1
        if (polls >= updating_asks_max) {
          phase = 'reloading'
          window.clearInterval(timer)
          update_set((now) =>
            now === null ? now : { ...now, state: 'failed', words: 'The update did not finish.' },
          )
          return
        }
        phase = 'waiting'
        if (read) update_set(read)
      })
    }, updating_ask_ms)
    return () => window.clearInterval(timer)
  }, [updating, before])

  const start = useCallback(async () => {
    const here = screen.current
    if (!here) return
    refusal_set(null)
    const said = await update_start()
    if (here.aborted) return

    if (said !== null) {
      refusal_set(said)
      return
    }

    const read = await update_read(false, here)
    if (here.aborted) return
    update_set((now) => read ?? (now === null ? now : { ...now, state: 'updating' }))
  }, [])
  const retry = useCallback(() => attempt_set((count) => count + 1), [])
  return { update, refusal, start, check_failed, retry }
}

// Home and the list show the same dot. A completed answer belongs to this Mac
// while either stays visible. A pending read belongs only to its current visit.
export const UpdateWaiting = createContext(false)

export function use_update_waiting(shown: boolean): boolean {
  const [known, known_set] = useState<boolean | null>(null)
  use_visible_visit((here) => {
    if (!shown) {
      known_set(null)
      return
    }
    if (known !== null) return

    return ask_update(here, false, (read) => known_set(update_waits(read)), () => {})
  }, [shown, known])
  return known ?? false
}
