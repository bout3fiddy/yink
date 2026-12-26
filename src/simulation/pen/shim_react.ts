// Only as much of React as the hooks that hold a board's connection need, without a screen: state,
// memos and effects, run again when something they depend on changed.

type Deps = readonly unknown[] | undefined
type Slot = { value?: unknown; deps?: Deps; end?: (() => void) | void }

let rendering: Mounted<unknown> | null = null

class Mounted<T> {
  readonly slots: Slot[] = []
  at = 0
  // Layout effects first, as React has it.
  readonly due: [(() => void)[], (() => void)[]] = [[], []]
  value: T | null = null
  private phase: 'idle' | 'due' | 'ended' = 'idle'

  constructor(private readonly make: () => T, private readonly told: (value: T) => void) {}

  slot(): Slot {
    return (this.slots[this.at++] ??= {})
  }

  again(): void {
    if (this.phase !== 'idle') return
    this.phase = 'due'
    queueMicrotask(() => {
      if (this.phase === 'due') this.render()
    })
  }

  render(): void {
    this.phase = 'idle'
    this.at = 0
    rendering = this as Mounted<unknown>
    try {
      this.value = this.make()
    } finally {
      rendering = null
    }
    for (const due of this.due) for (const run of due.splice(0)) run()
    this.told(this.value)
  }

  end(): void {
    this.phase = 'ended'
    for (const slot of this.slots) slot.end?.()
  }
}

export function mount<T>(make: () => T, told: (value: T) => void): () => void {
  const mounted = new Mounted(make, told)
  mounted.render()
  return () => mounted.end()
}

const here = () => rendering!
const same = (a: Deps, b: Deps) => a !== undefined && b !== undefined &&
  a.length === b.length && a.every((one, at) => Object.is(one, b[at]))

export function useRef<T>(first: T): { current: T } {
  const slot = here().slot()
  return (slot.value ??= { current: first }) as { current: T }
}

export function useState<T>(first: T | (() => T)): [T, (next: T | ((was: T) => T)) => void] {
  const mounted = here()
  const slot = mounted.slot()
  if (!('value' in slot)) slot.value = typeof first === 'function' ? (first as () => T)() : first
  const set = useRef((next: T | ((was: T) => T)) => {
    const value = typeof next === 'function' ? (next as (was: T) => T)(slot.value as T) : next
    if (Object.is(value, slot.value)) return
    slot.value = value
    mounted.again()
  })
  return [slot.value as T, set.current]
}

export function useMemo<T>(make: () => T, deps: Deps): T {
  const slot = here().slot()
  if (!same(slot.deps, deps)) Object.assign(slot, { value: make(), deps })
  return slot.value as T
}

export const useCallback = <T>(run: T, deps: Deps): T => useMemo(() => run, deps)

function effect(order: 0 | 1, run: () => (() => void) | void, deps: Deps): void {
  const mounted = here()
  const slot = mounted.slot()
  if (same(slot.deps, deps)) return
  slot.deps = deps
  mounted.due[order].push(() => {
    slot.end?.()
    slot.end = run()
  })
}
export const useLayoutEffect = (run: () => (() => void) | void, deps?: Deps) => effect(0, run, deps)
export const useEffect = (run: () => (() => void) | void, deps?: Deps) => effect(1, run, deps)
