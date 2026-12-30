import { assert } from '../shared/assert'

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

export const kept_prefix = 'yink.kept.'
export const kept_chars_max = 512 * 1024

const forgotten_prefixes = [kept_prefix, 'yink-page-visits-']
const forgotten_keys = new Set(['yink-page-visit-order'])

function forgotten(name: string): boolean {
  return forgotten_keys.has(name) || forgotten_prefixes.some((prefix) => name.startsWith(prefix))
}

const local = (): Store => window.localStorage
const listeners = new Set<() => void>()

export function kept_listen(run: () => void): () => void {
  listeners.add(run)
  return () => void listeners.delete(run)
}

export function kept_read<T>(
  name: string, parse: (text: string) => T | null, store: () => Store = local,
): T | null {
  assert(name.length > 0, 'what is kept has a name')
  try {
    const text = store().getItem(kept_prefix + name)
    return text === null ? null : parse(text)
  } catch {
    return null
  }
}

export function kept_write(name: string, text: string, store: () => Store = local): void {
  assert(name.length > 0, 'what is kept has a name')
  try {
    if (text.length <= kept_chars_max) store().setItem(kept_prefix + name, text)
    else store().removeItem(kept_prefix + name)
  } catch {
    try {
      store().removeItem(kept_prefix + name)
    } catch {
    }
  }
}

export function kept_forget(store: () => Store = local): void {
  try {
    const held = store()
    for (let i = held.length - 1; i >= 0; i--) {
      const name = held.key(i)
      if (name !== null && forgotten(name)) held.removeItem(name)
    }
  } catch {
  }
}

export function kept_refuse(): void {
  kept_forget()
  for (const run of [...listeners]) run()
}

const refusal_reloaded = 'yink.refused.reloaded'

function refusal_named(): boolean {
  return typeof window.name === 'string' && window.name.includes(refusal_reloaded)
}

export function refusal_reload_begin(): boolean {
  try {
    if (window.sessionStorage.getItem(refusal_reloaded) !== null) return false
    window.sessionStorage.setItem(refusal_reloaded, '1')
    return true
  } catch {
    if (refusal_named()) return false
    window.name = `${typeof window.name === 'string' ? window.name : ''} ${refusal_reloaded}`
    return true
  }
}

export function refusal_reload_clear(): void {
  try {
    window.sessionStorage.removeItem(refusal_reloaded)
  } catch {
    if (refusal_named()) window.name = window.name.replace(refusal_reloaded, '').trim()
  }
}

const refusal_caches = ['yink-app-1', 'board-media-1']
const refused_wait_ms = 1000

export function refusal_emptied(): Promise<void> {
  const stores = typeof caches === 'undefined' ? null : caches
  if (stores === null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, refused_wait_ms)
    const done = (): void => {
      window.clearTimeout(timer)
      resolve()
    }
    Promise.all(refusal_caches.map((name) => stores.delete(name))).then(done, done)
  })
}

export function kept_json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
