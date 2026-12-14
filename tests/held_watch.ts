// The questions a page keeps with its board, held until what they read changes: on its one held
// connection (src/shared/held.ts), or as plain requests where it has none. When each was asked,
// and what each was answered with, whichever way it went.

import type { Page, Request } from '@playwright/test'

// null while waiting, undefined when cancelled, otherwise the answer (possibly empty).
export type Held = {
  readonly path: string
  readonly asked_ms: number
  text: string | null | undefined
}

function cancel<Key>(pending: Map<Key, Held>, key: Key) {
  const entry = pending.get(key)
  if (entry) entry.text = undefined
  pending.delete(key)
}

export function held_watch(page: Page, matches: (path: string) => boolean): Held[] {
  const seen: Held[] = []
  const plain = new Map<Request, Held>()
  const ask = (path: string): Held | null => {
    if (!matches(path)) return null
    const entry: Held = { path, asked_ms: Date.now(), text: null }
    seen.push(entry)
    return entry
  }

  page.on('request', (request) => {
    const url = new URL(request.url())
    const entry = ask(url.pathname + url.search)
    if (entry) plain.set(request, entry)
  })
  page.on('response', (response) => {
    const entry = plain.get(response.request())
    plain.delete(response.request())
    if (entry)
      void response.text().then(
        (text) => (entry.text = text),
        () => (entry.text = undefined),
      )
  })
  page.on('requestfailed', (request) => cancel(plain, request))
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/held') return
    const asked = new Map<number, Held>()
    socket.on('framesent', ({ payload }) => {
      const said = JSON.parse(String(payload)) as { ask?: number; path?: string; gone?: number }
      if (said.gone !== undefined) cancel(asked, said.gone)
      if (said.ask === undefined) return
      const entry = ask(said.path ?? '')
      if (entry) asked.set(said.ask, entry)
    })
    socket.on('framereceived', ({ payload }) => {
      const text = String(payload)
      const at = text.indexOf('\n')
      const head = JSON.parse(at < 0 ? text : text.slice(0, at)) as { answer?: number }
      if (head.answer === undefined) return
      const entry = asked.get(head.answer)
      if (entry) entry.text = text.slice(at + 1)
      asked.delete(head.answer)
    })
    socket.on('close', () => {
      for (const id of asked.keys()) cancel(asked, id)
    })
  })
  return seen
}
