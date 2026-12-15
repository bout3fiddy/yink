// Home and the rail keep the last whole list on screen while reading. A local
// edit supersedes an older read even if the next answer has the same bytes.
import { board_sessions_poll_interval_ms } from '../shared/constants'

type Snapshot = { text: string; generation: number }

export function arrival(
  shown: Snapshot | null, read: Snapshot, current: number,
): 'superseded' | 'same' | 'changed' {
  if (read.generation !== current) return 'superseded'
  if (shown?.generation === current && shown.text === read.text) return 'same'
  return 'changed'
}

type List<T> = {
  read: (gone: AbortSignal) => Promise<string | null>
  parse: (text: string) => T | null
  show: (value: T) => void
  generation?: () => number
  failed?: (failed: boolean) => void
}

export function list_poll<T>({ read, parse, show, generation, failed }: List<T>): () => void {
  let timer = 0
  let shown: Snapshot | null = null
  const gone = new AbortController()

  const received = (text: string | null, before: number) => {
    if (text === null) return failed?.(true)
    const next = { text, generation: before }
    switch (arrival(shown, next, generation?.() ?? 0)) {
      case 'superseded': return
      case 'same': return failed?.(false)
      case 'changed': {
        const value = parse(text)
        failed?.(value === null)
        if (value !== null) {
          shown = next
          show(value)
        }
      }
    }
  }

  const poll = async (): Promise<void> => {
    if (!window.document.hidden || !shown) {
      const before = generation?.() ?? 0
      const text = await read(gone.signal)
      if (gone.signal.aborted) return
      received(text, before)
    }
    timer = window.setTimeout(() => void poll(), board_sessions_poll_interval_ms)
  }
  void poll()
  return () => {
    window.clearTimeout(timer)
    gone.abort()
  }
}
