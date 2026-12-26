// What a page was told by its computer: the last answer from each address it asks, whatever it
// shows of it. Answers come to a page by a request of their own, or by the one live connection
// on which it holds the questions that wait for a change (src/shared/held.ts).

import { held_heard_read, held_said_read, path_held } from '../../shared/held'
import { ClientSocket } from '../outside/network'
import type { Page } from './page'

export type Heard = {
  readonly count: number
  readonly board: string | null
  readonly search: string
  readonly text: string
}

// Said in place of a list that is as it was told last (src/client/list_poll.ts).
const as_before = /^\{[^[\]]*"unchanged":true/

function keep(page: Page, count: number, { pathname, searchParams }: URL, text: string): void {
  if ((page.heard.get(pathname)?.count ?? 0) > count || as_before.test(text)) return
  const board = searchParams.get('session')
  page.heard.set(pathname, { count, board, search: searchParams.toString(), text })
}

function refused_keep(page: Page, { pathname }: URL, status: number): void {
  if (status < 400) return void page.refused.delete(pathname)
  page.refused_count += 1
  page.refused.set(pathname, status)
}

export function heard_keep(page: Page, url: URL, answer: Response): void {
  refused_keep(page, url, answer.status)
  if (!answer.ok || !/json/.test(answer.headers.get('content-type') ?? '')) return
  const count = ++page.heard_count
  void answer.clone().text().then((text) => keep(page, count, url, text), () => {})
}

// The answer to a change that a page made may hold all of the list as it is since.
export function change_heard(page: Page, url: URL, answer: Response): void {
  if (answer.status >= 400) page.refused_count += 1
  if (!answer.ok || !/json/.test(answer.headers.get('content-type') ?? '')) return
  const count = ++page.heard_count
  void answer.clone().json().then(({ state }: { state?: unknown }) => {
    if (typeof state === 'object' && state !== null && page.heard.has(url.pathname)) {
      keep(page, count, url, JSON.stringify(state))
    }
  }).catch(() => {})
}

// The network drops it: neither end says goodbye. One that goes another way than the browser's own
// is left as it is.
function socket_cut(socket: WebSocket): void {
  if (!(socket instanceof ClientSocket)) return
  if (socket.server_end !== null) socket.server_end.cut()
  else socket.ended(1006, '', true)
}

// Every live connection of the page. One that holds questions is listened to.
export function socket_heard(page: Page, at: string, socket: WebSocket): void {
  const { pathname: path } = new URL(at, page.entry.url)
  page.sockets.push({ path, socket })
  page.device.screens.on_socket?.(page, path, socket, () => socket_cut(socket))
  if (path !== path_held) return
  const asked = new Map<number, string>()
  const send = socket.send.bind(socket)
  socket.send = (words) => {
    const said = typeof words === 'string' ? held_said_read(words) : null
    if (said !== null && 'ask' in said) {
      asked.set(said.ask, said.path)
      page.on_ask?.('GET', new URL(said.path, page.entry.url))
    }
    if (said !== null && 'gone' in said) asked.delete(said.gone)
    send(words)
  }
  socket.addEventListener('message', ({ data }) => {
    const heard = typeof data === 'string' ? held_heard_read(data) : null
    if (heard === null || !('answer' in heard.head)) return
    const question = asked.get(heard.head.answer)
    asked.delete(heard.head.answer)
    if (question === undefined) return
    const url = new URL(question, page.entry.url)
    refused_keep(page, url, Number(heard.head.status))
    if (heard.head.status === 200) keep(page, ++page.heard_count, url, heard.body)
  })
}
