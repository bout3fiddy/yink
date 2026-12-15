// A signal that ends a request after `ms`, or sooner when `gone` does. It is one controller and
// not `AbortSignal.any`: Playwright's WebKit never ends a fetch by a joined signal, so a question
// whose connection had died was waited for until a reload. Not measured on an iPad, whose
// browsers are WebKit too.

import { assert } from '../shared/assert'

export function signal_within(ms: number, gone: AbortSignal): AbortSignal {
  assert(Number.isFinite(ms) && ms > 0, 'a request is given some time')
  const controller = new AbortController()
  if (gone.aborted) {
    controller.abort()
    return controller.signal
  }

  // Whichever ends first releases the other immediately.
  const end = () => {
    clearTimeout(deadline)
    controller.abort()
  }
  const deadline = setTimeout(end, ms)
  gone.addEventListener('abort', end, { signal: controller.signal })
  return controller.signal
}
