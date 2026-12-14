import type { Atom, TLStore } from 'tldraw'

// Whether a board's store holds its whole drawing yet, and how to hurry what is still coming.
export type BoardLoading = {
  readonly whole: Atom<boolean>
  front(): string | null
  finish: () => void
}

export const loadings = new WeakMap<TLStore, BoardLoading>()

export function board_loading(store: TLStore): BoardLoading | null {
  return loadings.get(store) ?? null
}
