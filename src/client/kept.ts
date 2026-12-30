import { assert } from '../shared/assert'

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

export const kept_prefix = 'yink.kept.'
export const kept_chars_max = 512 * 1024

const refused_key = 'yink.refused.signal'
const forgotten_prefixes = [
  kept_prefix, 'yink-page-visits-', 'yink.data-feed.v1.', 'yink.chat.drawn.',
]
const forgotten_keys = new Set(['yink-page-visit-order'])
const guest_stroke = (name: string): boolean => name.startsWith('strokes.guest:')

function forgotten(name: string): boolean {
  return forgotten_keys.has(name) || forgotten_prefixes.some((prefix) => name.startsWith(prefix))
}

const local = (): Store => window.localStorage
const listeners = new Set<() => void>()
const refused_scopes = new WeakSet<object>()
const global_scope = {}
const scope = (): object => (globalThis as { window?: object }).window ?? global_scope
const refused_now = (): boolean => refused_scopes.has(scope())
const tabs_signal = (): boolean =>
  typeof window !== 'undefined' && typeof window.addEventListener === 'function'

function set_refused(value: boolean): void {
  if (value) refused_scopes.add(scope())
  else refused_scopes.delete(scope())
}

function refused_marked(): boolean {
  try {
    return local().getItem(refused_key) !== null
  } catch {
    return false
  }
}

function refused_store(value: string | null): void {
  try {
    if (value === null) local().removeItem(refused_key)
    else local().setItem(refused_key, value)
  } catch {
  }
}

if (tabs_signal()) {
  window.addEventListener('storage', (event) => {
    if (event.key !== refused_key) return
    if (event.newValue === null) return set_refused(false)
    if (!refused_marked()) return
    set_refused(true)
    kept_forget()
    for (const run of [...listeners]) run()
    refusal_reload()
  })
}

export function kept_refused(): boolean {
  return refused_now() || (tabs_signal() && refused_marked())
}

export function kept_listen(run: () => void): () => void {
  listeners.add(run)
  return () => void listeners.delete(run)
}

export function kept_read<T>(
  name: string, parse: (text: string) => T | null, store: () => Store = local,
): T | null {
  assert(name.length > 0, 'what is kept has a name')
  if (kept_refused() && !guest_stroke(name)) return null
  try {
    const text = store().getItem(kept_prefix + name)
    return text === null ? null : parse(text)
  } catch {
    return null
  }
}

export function kept_write(name: string, text: string, store: () => Store = local): void {
  assert(name.length > 0, 'what is kept has a name')
  const key = kept_prefix + name
  if (kept_refused() && !guest_stroke(name)) {
    try {
      store().removeItem(key)
    } catch {
    }
    return
  }
  try {
    if (text.length <= kept_chars_max) store().setItem(key, text)
    else store().removeItem(key)
  } catch {
    try {
      store().removeItem(key)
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
  set_refused(true)
  if (tabs_signal()) refused_store('1')
  kept_forget()
  if (tabs_signal()) refused_store('1')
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
  set_refused(false)
  refused_store(null)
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

export function refusal_reload(): void {
  if (typeof window === 'undefined' || typeof window.location?.reload !== 'function') return
  if (!refusal_reload_begin()) return
  void refusal_emptied().then(() => window.location.reload())
}

export function kept_json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
