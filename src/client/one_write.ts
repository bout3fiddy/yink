// One change saved at a time, from a sheet: busy while it is sent, and a refusal kept to be said
// where it was asked. A to-do's sheet and a workflow's.

import { useEffect, useRef, useState } from 'react'

export type Written = { readonly ok: boolean; readonly message?: string }

type Save = { phase: 'ready' | 'saving' } | { phase: 'refused'; message: string }

// `key` names what is being changed: another, and what was said of the last goes.
export function use_one_write(key?: string) {
  const [save, set] = useState<Save>({ phase: 'ready' })
  const pending = useRef<Promise<Written> | null>(null)
  useEffect(() => {
    set({ phase: 'ready' })
    return () => {
      pending.current = null
    }
  }, [key])
  const run = (write: () => Promise<Written>, then?: () => void) => {
    if (pending.current) return

    const request = write()
    pending.current = request
    set({ phase: 'saving' })
    void request.then((done) => {
      if (pending.current !== request) return

      pending.current = null

      if (!done.ok) return set({ phase: 'refused', message: done.message ?? 'Could not save.' })

      set({ phase: 'ready' })
      then?.()
    })
  }
  const error = save.phase === 'refused' ? save.message : null
  return { busy: save.phase === 'saving', error, run }
}
