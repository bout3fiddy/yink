// A reader already up to date waits for one change. The route then rereads the source.
import { assert } from '../shared/assert'

type Changes = { watch(wake: () => void): (() => void) | null }

// What ended the wait: a change, nothing within the bound or the reader gone, or no room to wait.
export type Woken = 'changed' | 'quiet' | 'refused'

export function wait_for_change(
  signal: AbortSignal,
  source: Changes,
  wait_ms: number,
): Promise<Woken> {
  assert(wait_ms > 0 && Number.isFinite(wait_ms), 'a held read ends within a bound')
  if (signal.aborted) return Promise.resolve('quiet')

  return new Promise<Woken>((resolve) => {
    let phase: 'registering' | 'waiting' | 'refused' | 'settled' = 'registering'
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | null = null

    const settle = (woken: Woken) => {
      if (phase === 'settled') return
      phase = 'settled'
      clearTimeout(timer)
      signal.removeEventListener('abort', quiet)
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
    timer = stop === null ? setTimeout(() => settle('refused'), 0) : setTimeout(quiet, wait_ms)
    signal.addEventListener('abort', quiet, { once: true })
  })
}
