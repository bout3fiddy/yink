// A visit ends when the address changes. React can spend hundreds of
// milliseconds building the next screen before it cleans up the old one.
import { createContext, useContext, useEffect, useLayoutEffect, type DependencyList } from 'react'

export const Visit = createContext<AbortSignal | null>(null)
type Begin = (gone: AbortSignal) => void | (() => void)

// The first of navigation or component cleanup owns disposal. An effect
// can cause navigation itself, including while installing its disposer.
export function during_visit(visit: AbortSignal | null, begin: Begin) {
  if (visit?.aborted) return
  const work = new AbortController()
  let dispose: ReturnType<Begin>
  const stop = () => {
    if (work.signal.aborted) return
    visit?.removeEventListener('abort', stop)
    work.abort()
    dispose?.()
  }
  visit?.addEventListener('abort', stop, { once: true })
  try {
    dispose = begin(work.signal)
  } catch (error) {
    stop()
    throw error
  }
  if (work.signal.aborted) dispose?.()
  return stop
}

export function use_visit(begin: Begin, dependencies: DependencyList) {
  const visit = useContext(Visit)
  useEffect(() => during_visit(visit, begin), [visit, ...dependencies])
}

// A drawer can leave without changing the address. It owns its reads
// only while shown, even if an animation keeps it mounted.
export function use_visible_visit(begin: Begin, dependencies: DependencyList) {
  const visit = useContext(Visit)
  useLayoutEffect(() => during_visit(visit, begin), [visit, ...dependencies])
}
