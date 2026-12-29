import { createContext, useContext, useEffect, useLayoutEffect, type DependencyList } from 'react'

export const Visit = createContext<AbortSignal | null>(null)
type Begin = (gone: AbortSignal) => void | (() => void)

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

export function use_visible_visit(begin: Begin, dependencies: DependencyList) {
  const visit = useContext(Visit)
  useLayoutEffect(() => during_visit(visit, begin), [visit, ...dependencies])
}
