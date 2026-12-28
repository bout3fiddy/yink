// One change saved at a time, from a sheet: busy while it is sent, and a refusal kept to be said
// where it was asked. A to-do's sheet and a workflow's.

import { useEffect, useRef, useState } from 'react'

export type Written = { readonly ok: boolean; readonly message?: string }

type Save = { phase: 'ready' | 'saving' } | { phase: 'refused'; message: string }

type Going = { key: string | undefined; then?: () => void }

type Next = Going & { slot: string | undefined; write: () => Promise<Written> }

// `key` names what is being changed: another, and what was said of the last goes.
export function use_one_write(key?: string) {
  const [save, set] = useState<Save>({ phase: 'ready' })
  const pending = useRef<Promise<Written> | null>(null)
  const going = useRef<Going | null>(null)
  const next = useRef<Next[]>([])
  const live = useRef(key)
  const gone = useRef(false)
  live.current = key
  useEffect(() => {
    next.current = []
    if (pending.current === null) set({ phase: 'ready' })
  }, [key])
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
    }
  }, [])
  const start = (entry: Next) => {
    const request = entry.write()
    pending.current = request
    going.current = entry
    if (!gone.current) set({ phase: 'saving' })
    void request.then((done) => {
      if (pending.current !== request) return

      pending.current = null
      const said = going.current
      const after = next.current.shift() ?? null
      going.current = null
      if (after !== null) return start(after)
      if (gone.current) return
      if (said === null || said.key !== live.current) return set({ phase: 'ready' })
      if (!done.ok) return set({ phase: 'refused', message: done.message ?? 'Could not save.' })

      set({ phase: 'ready' })
      said.then?.()
    })
  }
  const run = (
    write: () => Promise<Written>,
    then?: () => void,
    slot: string | undefined = key,
  ) => {
    const entry = { key, slot, write, then }
    if (pending.current) {
      next.current = [...next.current.filter((one) => one.slot !== slot), entry]
      return
    }
    start(entry)
  }
  const error = save.phase === 'refused' ? save.message : null
  return { busy: save.phase === 'saving', error, run }
}
