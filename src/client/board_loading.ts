import { react, type Atom, type TLStore } from 'tldraw'

export type BoardLoading = {
  readonly whole: Atom<boolean>
  front(): string | null
  finish: () => void
}

export const loadings = new WeakMap<TLStore, BoardLoading>()

export function board_loading(store: TLStore): BoardLoading | null {
  return loadings.get(store) ?? null
}

export function after_arrival(store: TLStore, move: () => void): () => void {
  const loading = board_loading(store)
  if (!loading || loading.whole.get()) {
    move()
    return () => {}
  }

  loading.finish()
  return arrival_watch(() => loading.whole.get(), move)
}

export function arrival_watch(ready: () => boolean, move: () => void): () => void {
  let phase: 'waiting' | 'scheduled' | 'moved' | 'cancelled' = 'waiting'
  const stop = react('turn after opening', () => {
    if (!ready() || phase !== 'waiting') return

    phase = 'scheduled'
    queueMicrotask(() => {
      if (phase !== 'scheduled') return
      if (!ready()) {
        phase = 'waiting'
        return
      }

      phase = 'moved'
      stop()
      move()
    })
  })
  return () => {
    if (phase === 'cancelled' || phase === 'moved') return

    phase = 'cancelled'
    stop()
  }
}
