// A reader already up to date waits for one change. The route then rereads the source.
import { assert } from '../shared/assert'

type Changes = { watch(wake: () => void): (() => void) | null }

export function wait_for_change(
  signal: AbortSignal,
  source: Changes,
  wait_ms: number,
): Promise<void> {
  assert(wait_ms > 0 && Number.isFinite(wait_ms), 'a held read ends within a bound')
  if (signal.aborted) return Promise.resolve()

  return new Promise<void>((resolve) => {
    let phase: 'registering' | 'waiting' | 'refused' | 'settled' = 'registering'
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | null = null

    const done = () => {
      if (phase === 'settled') return
      phase = 'settled'
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      stop?.()
      resolve()
    }

    stop = source.watch(done)
    // An immediate change can precede the return of the unsubscribe function.
    if (phase !== 'registering') return stop?.()
    if (signal.aborted) return done()
    phase = stop === null ? 'refused' : 'waiting'
    // Yield even on refusal, so a busy board can finish other requests.
    timer = setTimeout(done, phase === 'refused' ? 0 : wait_ms)
    signal.addEventListener('abort', done, { once: true })
  })
}
