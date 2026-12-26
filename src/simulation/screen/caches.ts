// Answers a browser keeps for the program a site runs beside its pages: stores by name, and in each
// one the answers by their address. They stay when that program and the browser end.

import type { Kept } from './storage'

type KeptAnswer = {
  readonly status: number
  readonly headers: [string, string][]
  readonly bytes: Uint8Array<ArrayBuffer>
}
type Store = Map<string, KeptAnswer>
export type Stores = Map<string, Store>

const bodiless = [204, 205, 304]

type Around = {
  readonly origin: string
  readonly state: () => Kept['state']
  // The next turn: nothing here is there at once.
  readonly turn: () => Promise<void>
}

type Asked = string | URL | Request

// Made for each start of the program that uses them.
export function caches_make(stores: Stores, { origin, state, turn }: Around): object {
  const address = (asked: Asked) =>
    new URL(asked instanceof Request ? asked.url : String(asked), origin).href
  const allowed = async (): Promise<void> => {
    await turn()
    if (state() !== 'refused') return
    throw new DOMException('The operation is insecure.', 'SecurityError')
  }
  class Cache {
    constructor(private readonly store: Store) {}

    async match(asked: Asked): Promise<Response | undefined> {
      await turn()
      const found = this.store.get(address(asked))
      if (found === undefined) return undefined
      const { status, headers, bytes } = found
      return new Response(bodiless.includes(status) ? null : bytes.slice(), { status, headers })
    }

    async put(asked: Asked, answer: Response): Promise<void> {
      if (answer.status === 206) throw new TypeError('A part of an answer cannot be kept.')
      const headers = [...answer.headers]
      const bytes = new Uint8Array(await answer.arrayBuffer())
      await turn()
      if (state() !== 'open') {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      }
      this.store.set(address(asked), { status: answer.status, headers, bytes })
    }

    async delete(asked: Asked): Promise<boolean> {
      await turn()
      return this.store.delete(address(asked))
    }

    async keys(): Promise<Request[]> {
      await turn()
      return [...this.store.keys()].map((url) => new Request(url))
    }
  }
  return {
    open: async (name: string) => {
      await allowed()
      const store: Store = stores.get(name) ?? new Map()
      stores.set(name, store)
      return new Cache(store)
    },
    // Whoever has it open still goes on with it, by itself.
    delete: async (name: string) => allowed().then(() => stores.delete(name)),
    has: async (name: string) => allowed().then(() => stores.has(name)),
    keys: async () => allowed().then(() => [...stores.keys()]),
  }
}
