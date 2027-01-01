import { time_real, type TimerHandle } from '../shared/time'
import { body_grant } from './http_body'
import { assert } from '../shared/assert'

type Changes = { watch(wake: () => void): (() => void) | null }

export const refused_wait_ms = 500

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
    if (phase !== 'registering') return stop?.()
    if (signal.aborted) return quiet()
    phase = stop === null ? 'refused' : 'waiting'
    timer = stop === null
      ? time.timeout_set(() => settle('refused'), Math.min(wait_ms, refused_wait_ms))
      : time.timeout_set(quiet, wait_ms)
    signal.addEventListener('abort', quiet, { once: true })
    detach = grant?.own(quiet)
  })
}
