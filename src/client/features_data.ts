import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { feature_names, features_now, type FeaturesNow } from '../shared/features'
import { kept_json, kept_read, kept_write } from './kept'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

const path_features = '/api/features'
const request_timeout_ms = 15_000

type Features =
  | { phase: 'idle'; known: FeaturesNow | null }
  | { phase: 'reading'; known: FeaturesNow | null; owner: AbortController }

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

const features_kept = () => kept_read('features', (text) => features_parse(kept_json(text)))
let features: Features = { phase: 'idle', known: features_kept() }

async function features_read(): Promise<void> {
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

  if (read !== null) kept_write('features', JSON.stringify({ features: read }))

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

export function use_features(): FeaturesNow | null {
  return useSyncExternalStore(features_subscribe, () => features.known)
}
