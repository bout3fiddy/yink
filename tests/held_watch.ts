// The questions a page keeps with its board, held until what they read changes: on its one held
// connection (src/shared/held.ts), or as plain requests where it has none. When each was asked,
// and what each was answered with, whichever way it went.

import type { Page, Request } from '@playwright/test'

export type Held = { readonly path: string; readonly asked_ms: number; text: string | null }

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
    if (entry)
      void response.text().then(
        (text) => (entry.text = text),
        () => {},
      )
  })
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/held') return
    const asked = new Map<number, Held>()
    socket.on('framesent', ({ payload }) => {
      const said = JSON.parse(String(payload)) as { ask?: number; path?: string }
      const entry = said.ask === undefined ? null : ask(said.path ?? '')
      if (entry) asked.set(said.ask!, entry)
    })
    socket.on('framereceived', ({ payload }) => {
      const text = String(payload)
      const at = text.indexOf('\n')
      const head = JSON.parse(at < 0 ? text : text.slice(0, at)) as { answer?: number }
      const entry = head.answer === undefined ? undefined : asked.get(head.answer)
      if (entry) entry.text = text.slice(at + 1)
    })
  })
  return seen
}
