import { react, type Atom, type TLStore } from 'tldraw'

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

// A page record may be present before its drawing. Hurry batches already received, then
// wait for the store to confirm them all, including any still crossing the network.
// Callers cancel on departure or when a later choice replaces this one.
export function after_arrival(store: TLStore, move: () => void): () => void {
  const loading = board_loading(store)
  if (!loading || loading.whole.get()) {
    move()
    return () => {}
  }

  loading.finish()
  let active = true
  const stop = react('turn after opening', () => {
    if (!loading.whole.get()) return
    queueMicrotask(() => {
      if (!active || !loading.whole.get()) return
      cancel()
      move()
    })
  })
  const cancel = () => {
    active = false
    stop()
  }
  return cancel
}
