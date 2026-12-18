// A reader already up to date waits for one change. The route then rereads the source.
import { time_real, type TimerHandle } from '../shared/time'
import { body_grant } from './http_body'
import { assert } from '../shared/assert'

type Changes = { watch(wake: () => void): (() => void) | null }

// What ended the wait: a change, nothing within the bound or the reader gone, or no room to wait.
export type Woken = 'changed' | 'quiet' | 'refused'

export function wait_for_change(
  reader: Request | AbortSignal,
  source: Changes,
  wait_ms: number,
): Promise<Woken> {
  assert(wait_ms > 0 && Number.isFinite(wait_ms), 'a held read ends within a bound')
  const grant = reader instanceof Request ? body_grant(reader) : undefined
  const signal = reader instanceof Request ? reader.signal : reader
  const time = grant?.time ?? time_real
  if (signal.aborted || grant?.live === false) return Promise.resolve('quiet')

  return new Promise<Woken>((resolve) => {
    let phase: 'registering' | 'waiting' | 'refused' | 'settled' = 'registering'
    let timer: TimerHandle | undefined
    let stop: (() => void) | null = null
    let detach: (() => void) | null | undefined

    const settle = (woken: Woken) => {
      if (phase === 'settled') return
      phase = 'settled'
      if (timer !== undefined) time.timeout_clear(timer)
      signal.removeEventListener('abort', quiet)
      detach?.()
      stop?.()
      resolve(woken)
    }
    const quiet = () => settle('quiet')

    stop = source.watch(() => settle('changed'))
    // An immediate change can precede the return of the unsubscribe function.
    if (phase !== 'registering') return stop?.()
    if (signal.aborted) return quiet()
    phase = stop === null ? 'refused' : 'waiting'
    // Yield even on refusal, so a busy board can finish other requests.
    timer = stop === null ? time.timeout_set(() => settle('refused'), 0)
      : time.timeout_set(quiet, wait_ms)
    signal.addEventListener('abort', quiet, { once: true })
    detach = grant?.own(quiet)
  })
}
