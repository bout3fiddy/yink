// The database a browser keeps for a page (IndexedDB), as far as Yink's page uses it: stores of
// things by one key, read and written in transactions. What was written is there for later pages
// of the same browser. Like the browser's other storage it may be full, or refused altogether.

import type { Page } from './page'

type Things = Map<string, unknown>
type Store = { readonly key_path: string; readonly things: Things }
export type Databases = Map<string, { version: number; readonly stores: Map<string, Store> }>

type Heard = ((event: unknown) => void) | null
const refusal = (name: string) => new DOMException('The database did not do it.', name)

function kept_in(things: Things, key: string, thing: unknown): void {
  if (thing === null) things.delete(key)
  else things.set(key, thing)
}

class IDBRequest {
  result: unknown = undefined
  error: DOMException | null = null
  onsuccess: Heard = null
  onerror: Heard = null
  onupgradeneeded: Heard = null
  onblocked: Heard = null
}

class IDBObjectStore {
  constructor(private readonly by: IDBTransaction, private readonly store: Store) {}

  private asks(run: () => unknown): IDBRequest {
    const request = new IDBRequest()
    this.by.adds(request, run)
    return request
  }

  get = (key: string) =>
    this.asks(() => structuredClone(this.by.seen(this.store).get(String(key))))
  getAll = () =>
    this.asks(() => [...this.by.seen(this.store).values()].map((one) => structuredClone(one)))
  delete = (key: string) => this.asks(() => void this.by.writes(this.store, String(key), null))
  put = (thing: Record<string, unknown>) => {
    const held = structuredClone(thing)
    return this.asks(() => {
      if (this.by.full()) throw refusal('QuotaExceededError')
      const key = String(held[this.store.key_path])
      this.by.writes(this.store, key, held)
      return key
    })
  }
}

// What it asks for is done one after another. All it changed is there at its end, or nothing.
class IDBTransaction {
  error: DOMException | null = null
  oncomplete: Heard = null
  onerror: Heard = null
  onabort: Heard = null
  private readonly written: { store: Store; key: string; thing: unknown }[] = []
  private waiting = 0
  private ended = false

  constructor(
    private readonly later: (run: () => void) => void,
    private readonly stores: Map<string, Store>,
    readonly full: () => boolean,
  ) {
    this.waiting = 1
    later(() => this.done())
  }

  objectStore(name: string): IDBObjectStore {
    const store = this.stores.get(name)
    if (store === undefined) throw refusal('NotFoundError')
    return new IDBObjectStore(this, store)
  }

  adds(request: IDBRequest, run: () => unknown): void {
    if (this.ended) throw refusal('TransactionInactiveError')
    this.waiting += 1
    this.later(() => {
      if (this.ended) return
      try {
        request.result = run()
        request.onsuccess?.({ target: request })
      } catch (error) {
        request.error = this.error = error as DOMException
        request.onerror?.({ target: request })
        return this.aborts()
      }
      // What it is told may ask for more in the same transaction.
      this.later(() => this.done())
    })
  }

  writes(store: Store, key: string, thing: unknown): void {
    this.written.push({ store, key, thing })
  }

  // What is kept, with what this transaction itself wrote.
  seen(store: Store): Things {
    const things = new Map(store.things)
    this.written.forEach((one) => one.store === store && kept_in(things, one.key, one.thing))
    return things
  }

  private aborts(): void {
    this.ended = true
    this.onabort?.({ target: this })
  }

  private done(): void {
    this.waiting -= 1
    if (this.waiting > 0 || this.ended) return
    this.ended = true
    for (const { store, key, thing } of this.written) kept_in(store.things, key, thing)
    this.oncomplete?.({ target: this })
  }
}

// A page that ends in the middle of a transaction has changed nothing.
export function database_names(page: Page): Record<string, unknown> {
  const { device, program } = page
  const later = (run: () => void) => void program.timer(run, 1, false, [])
  const opened = (name: string) => {
    const { stores } = device.databases.get(name)!
    return {
      createObjectStore: (store: string, { keyPath = 'id' }: { keyPath?: string } = {}) =>
        void stores.set(store, { key_path: keyPath, things: new Map() }),
      transaction: () => new IDBTransaction(later, stores, () => device.local.state === 'full'),
      close: () => {},
    }
  }
  const indexedDB = {
    open: (name: string, version = 1) => {
      const request = new IDBRequest()
      later(() => {
        if (device.local.state === 'refused') {
          request.error = refusal('UnknownError')
          return request.onerror?.({ target: request })
        }
        const kept = device.databases.get(name) ?? { version: 0, stores: new Map() }
        device.databases.set(name, kept)
        request.result = opened(name)
        if (kept.version < version) request.onupgradeneeded?.({ target: request })
        kept.version = version
        request.onsuccess?.({ target: request })
      })
      return request
    },
  }
  return { indexedDB, IDBRequest, IDBTransaction, IDBObjectStore }
}
