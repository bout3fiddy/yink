// What this device keeps of the computer's last answers, so that Home stands at once as the app
// opens, on any network, and is brought up to date when the computer answers. Each is read
// again as untrusted, by the same parser as a fresh one. All of it goes when the computer turns
// this device away (kept_page.ts). formal/KeptPage.tla has the rules.

import { assert } from '../shared/assert'

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

export const kept_prefix = 'yink.kept.'
// A browser gives an address about five million characters, and drafts come first.
export const kept_chars_max = 512 * 1024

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

// One too long to keep, or that storage refuses, leaves nothing: an older one would be wrong
// for longer than none is missed.
export function kept_write(name: string, text: string, store: () => Store = local): void {
  assert(name.length > 0, 'what is kept has a name')
  try {
    if (text.length <= kept_chars_max) store().setItem(kept_prefix + name, text)
    else store().removeItem(kept_prefix + name)
  } catch {
    try {
      store().removeItem(kept_prefix + name)
    } catch {
      // No storage here: the next opening asks the computer first, as it always did.
    }
  }
}

export function kept_forget(store: () => Store = local): void {
  try {
    const held = store()
    // Backwards, so a removal does not skip its neighbour. Bounded by the store's length.
    for (let i = held.length - 1; i >= 0; i--) {
      const name = held.key(i)
      if (name?.startsWith(kept_prefix)) held.removeItem(name)
    }
  } catch {
    // Restricted storage kept nothing.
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

// Whether this tab may reload once more after a refusal: once per tab until a list answers.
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

// A reload after a refusal must not be answered from the worker's kept app page, so the caches
// it keeps go first (public/sw.js, as the pair page's script in http_gate.ts does).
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

// The value of a JSON answer, or null for text that is none.
export function kept_json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
