import { useCallback, useEffect, useRef } from 'react'

export function use_name_finish(
  decide: (save: boolean, entered: boolean) => void,
  on_leave: 'keep' | 'discard' = 'discard',
) {
  const phase = useRef<'editing' | 'submitted' | 'cancelled'>('editing')
  const latest = useRef(decide)
  latest.current = decide
  const finish = useCallback((save: boolean, entered = false) => {
    if (phase.current !== 'editing') return
    phase.current = save ? 'submitted' : 'cancelled'
    latest.current(save, entered)
  }, [])

  useEffect(() => {
    if (on_leave === 'keep') return () => finish(true)
  }, [finish, on_leave])
  return finish
}
