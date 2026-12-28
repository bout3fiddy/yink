import { expect, test } from 'bun:test'
import { listen_retry } from './listen_retry'

test('the daemon grace wait ignores wall-clock steps in both directions', async () => {
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms

  try {
    const forward = new AbortController()
    let waits = 0
    const early = await listen_retry(
      forward.signal,
      async () => 'daemon_absent',
      async () => {
        waits += 1
        if (waits === 1) wall_ms += 60_000
        else forward.abort()
      },
      () => 0,
      1_000,
    )
    expect(early).not.toBe('daemon_gone')
    expect(forward.signal.aborted).toBe(true)

    const backward = new AbortController()
    waits = 0
    const late = await listen_retry(
      backward.signal,
      async () => 'daemon_absent',
      async () => {
        waits += 1
        if (waits === 1) wall_ms -= 60_000
        if (waits >= 4) backward.abort()
        else await Bun.sleep(4)
      },
      () => 0,
      5,
    )
    expect(late).toBe('daemon_gone')
  } finally {
    Date.now = date_now
  }
})
