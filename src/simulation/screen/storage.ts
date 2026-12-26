// What a browser keeps for a page: names and texts, shared by all pages of one browser, or for one
// tab alone. It may be full, or refused altogether, as in a private window.

export type Kept = {
  readonly values: Map<string, string>
  state: 'open' | 'full' | 'refused'
}

export const kept_make = (values = new Map<string, string>()): Kept => ({ values, state: 'open' })

const chars_max = 5 * 1024 * 1024 / 2

// `told` is called with each change, for the other pages of the browser.
export type Told = (name: string | null, was: string | null, is: string | null) => void

export class PageStorage {
  constructor(private readonly kept: Kept, private readonly told: Told) {}

  get length(): number {
    return this.kept.values.size
  }

  key(at: number): string | null {
    return [...this.kept.values.keys()][at] ?? null
  }

  getItem(name: string): string | null {
    return this.kept.values.get(String(name)) ?? null
  }

  setItem(name: string, value: string): void {
    const { values, state } = this.kept
    const [key, text] = [String(name), String(value)]
    const was = values.get(key) ?? null
    let size = key.length + text.length
    for (const [one, held] of values) if (one !== key) size += one.length + held.length
    const grows = text.length > (was?.length ?? -1)
    if ((state === 'full' && grows) || size > chars_max) {
      throw refusal('The quota has been exceeded.', 'QuotaExceededError')
    }
    values.set(key, text)
    if (was !== text) this.told(key, was, text)
  }

  removeItem(name: string): void {
    const was = this.kept.values.get(String(name)) ?? null
    if (this.kept.values.delete(String(name))) this.told(String(name), was, null)
  }

  clear(): void {
    if (this.kept.values.size === 0) return
    this.kept.values.clear()
    this.told(null, null, null)
  }
}

// Read at each use of `localStorage`: a browser told to keep nothing refuses the name itself.
export function storage_of(kept: Kept, told: Told): () => PageStorage {
  const storage = new PageStorage(kept, told)
  return () => {
    if (kept.state !== 'refused') return storage
    throw refusal('The operation is insecure.', 'SecurityError')
  }
}

// With the lines that asked, which these errors lack here.
function refusal(words: string, name: string): DOMException {
  const error = new DOMException(words, name)
  Object.defineProperty(error, 'stack', { value: new Error().stack })
  return error
}
