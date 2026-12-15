// Which flagged features this computer has on (shared/features.ts), for the page to show or
// leave out. Asked of the computer as the page opens and whenever it is looked at again, so a
// switch made while it lay open holds at the next look. Until the computer has answered, none
// is known: a feature's row or button is left out, since one that came and went would be worse
// than one that came late. A computer that does not answer leaves the build's own say.

import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { feature_names, features_now, type FeaturesNow } from '../shared/features'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

const path_features = '/api/features'
const request_timeout_ms = 15_000

type Features =
  | { phase: 'idle'; known: FeaturesNow | null }
  | { phase: 'reading'; known: FeaturesNow | null; owner: AbortController }

let features: Features = { phase: 'idle', known: null }
const listeners = new Set<() => void>()

function features_parse(value: unknown): FeaturesNow | null {
  const said = (value as { features?: Record<string, unknown> } | null)?.features

  if (said === null || typeof said !== 'object') return null

  const now = { ...features_now({}) }

  for (const name of feature_names) {
    if (typeof said[name] === 'boolean') now[name] = said[name]
  }

  assert(Object.keys(now).length === feature_names.length, 'every feature is known')
  return now
}

async function features_read(): Promise<void> {
  // A read from before sleep can hold a poll slot until its deadline. Only
  // the newest request can say which switches should be on after waking.
  if (features.phase === 'reading') features.owner.abort()
  const owner = new AbortController()
  const known = features.known
  features = { phase: 'reading', known, owner }
  let read: FeaturesNow | null = null

  try {
    const signal = signal_within(request_timeout_ms, owner.signal)
    const response = await poll_fetch(path_features, { cache: 'no-store', signal })
    read = response.ok ? features_parse(await response.json()) : null
  } catch {
    read = null
  }

  if (owner.signal.aborted) return

  // What was known stands when the computer does not answer; the build's say, when none was.
  const next = read ?? known ?? features_now({})
  const same = known !== null && feature_names.every((name) => known?.[name] === next[name])

  features = { phase: 'idle', known: same ? known : next }
  if (same) return

  for (const listener of listeners) listener()
}

const looked = () => {
  if (window.document.visibilityState === 'visible') void features_read()
}

export function features_subscribe(listener: () => void): () => void {
  listeners.add(listener)

  if (listeners.size === 1) {
    window.document.addEventListener('visibilitychange', looked)
    void features_read()
  }

  return () => {
    listeners.delete(listener)

    if (listeners.size === 0) {
      window.document.removeEventListener('visibilitychange', looked)
      if (features.phase === 'reading') features.owner.abort()
      features = { phase: 'idle', known: features.known }
    }
  }
}

// The flagged features that are on, or null until the computer has said.
export function use_features(): FeaturesNow | null {
  return useSyncExternalStore(features_subscribe, () => features.known)
}
