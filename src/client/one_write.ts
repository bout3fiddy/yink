import { useEffect, useRef, useState } from 'react'

export type Written = { readonly ok: boolean; readonly message?: string }

type Save = { phase: 'ready' | 'saving' } | { phase: 'refused'; message: string }

type Going = { key: string | undefined; slot: string | undefined; then?: () => void }

type Next = Going & { write: () => Promise<Written> }

type Refusal = {
  readonly key: string | undefined
  readonly slot: string | undefined
  readonly message: string
}

export function use_one_write(key?: string) {
  const [save, set] = useState<Save>({ phase: 'ready' })
  const pending = useRef<Promise<Written> | null>(null)
  const going = useRef<Going | null>(null)
  const next = useRef<Next[]>([])
  const refused = useRef<Refusal | null>(null)
  const live = useRef(key)
  const gone = useRef(false)
  live.current = key
  useEffect(() => {
    next.current = []
    refused.current = null
    if (pending.current === null) set({ phase: 'ready' })
  }, [key])
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
    }
  }, [])
  const start = (entry: Next) => {
    const prior = refused.current
    if (prior !== null && prior.slot === entry.slot) refused.current = null
    const request = entry.write()
    pending.current = request
    going.current = entry
    if (!gone.current) set({ phase: 'saving' })
    void request.then((done) => {
      if (pending.current !== request) return

      pending.current = null
      const said = going.current
      going.current = null
      const after = next.current.shift() ?? null
      if (after === null) return settled(done, said)
      held_refuse(done, said, after)
      start(after)
    })
  }
  const held_refuse = (done: Written, said: Going | null, after: Going) => {
    if (done.ok || said === null || said.key !== live.current || said.slot === after.slot) return

    refused.current = { key: said.key, slot: said.slot, message: done.message ?? 'Could not save.' }
  }
  const settled = (done: Written, said: Going | null) => {
    if (gone.current) return
    if (said === null || said.key !== live.current) return set({ phase: 'ready' })
    const kept = refused.current
    if (!done.ok || kept !== null) {
      return set({ phase: 'refused', message: kept?.message ?? done.message ?? 'Could not save.' })
    }

    set({ phase: 'ready' })
    said.then?.()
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
