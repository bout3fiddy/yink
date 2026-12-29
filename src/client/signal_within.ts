import { assert } from '../shared/assert'

export function signal_within(ms: number, gone: AbortSignal): AbortSignal {
  assert(Number.isFinite(ms) && ms > 0, 'a request is given some time')
  const controller = new AbortController()
  if (gone.aborted) {
    controller.abort()
    return controller.signal
  }

  const end = () => {
    clearTimeout(deadline)
    controller.abort()
  }
  const deadline = setTimeout(end, ms)
  gone.addEventListener('abort', end, { signal: controller.signal })
  return controller.signal
}
