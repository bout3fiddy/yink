import { setTimeout as delay } from 'node:timers/promises'
import { daemon_gone_ms_default } from '../shared/agent_idle'
import { assert } from '../shared/assert'

export type StreamResult =
  | 'retry'
  | 'retry_after_healthy'
  | 'daemon_absent'
  | 'daemon_gone'
  | 'generation_changed'
  | 'board_gone'
  | 'upgrade_required'
  | 'binding_rejected'
  | 'listener_busy'
  | 'invalid_frame'
  | 'output_failed'
  | 'stopped'

const backoff_ms_initial = 100
const backoff_ms_max = 2000

const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal })

export async function listen_retry(
  signal: AbortSignal,
  attempt: () => Promise<StreamResult>,
  wait = sleep,
  random = Math.random,
  daemon_gone_ms = daemon_gone_ms_default,
  now_ms = () => performance.now(),
) {
  assert(daemon_gone_ms > 0, 'daemon grace window is positive')
  let backoff_ms = backoff_ms_initial
  let daemon: { phase: 'finding' } | { phase: 'absent'; since_ms: number } = { phase: 'finding' }

  while (!signal.aborted) {
    const result = await attempt()

    if (signal.aborted) return result === 'output_failed' ? 'output_failed' : 'stopped'

    if (result === 'daemon_absent') {
      const now = now_ms()
      if (daemon.phase === 'finding') daemon = { phase: 'absent', since_ms: now }
      else if (now - daemon.since_ms >= daemon_gone_ms) return 'daemon_gone'
    } else if (result !== 'retry' && result !== 'retry_after_healthy') {
      return result
    } else {
      daemon = { phase: 'finding' }
    }

    if (result === 'retry_after_healthy') backoff_ms = backoff_ms_initial

    const wait_ms = Math.floor((backoff_ms / 2) * (1 + random()))
    assert(wait_ms >= backoff_ms / 2 && wait_ms <= backoff_ms, 'retry wait is in its window')

    try {
      await wait(wait_ms, signal)
    } catch (error) {
      if (!signal.aborted || !(error instanceof Error) || error.name !== 'AbortError') throw error
    }

    backoff_ms = Math.min(backoff_ms * 2, backoff_ms_max)
  }

  return 'stopped'
}
