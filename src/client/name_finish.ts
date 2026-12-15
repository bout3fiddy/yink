import { useCallback, useEffect, useRef } from 'react'

// Blur, the keyboard and leaving the page can all finish the same field. Only the first
// decision counts. A page keeps its last draft even when the dialog is put away mid-word.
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
