// A page's held questions, on its one live connection to the board (shared/held.ts): each is made
// into the request the page would have sent by itself, with the headers its connection came
// with and the address it came from, and answered by the server as that request would be. Who
// may ask what is judged there, for each question, as for any request: nothing here judges it.

import type { ServerSocket } from '../runtime/serve'
import { assert, AssertionError } from '../shared/assert'
import {
  held_answer_chars_max,
  held_answer_encode,
  held_asks_max,
  held_pong,
  held_said_read,
  held_type_chars_max,
  path_held,
} from '../shared/held'

type Peer = Pick<ServerSocket<unknown>, 'send' | 'close'>

// The server's answer to a request made here, as it answers one that came by itself.
export type HeldAnswer = (asked: Request) => Promise<Response>

// What belongs to the connection, and to no request it carries.
const connection_headers = [
  'upgrade',
  'connection',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
  'content-length',
  'transfer-encoding',
]

// A page that says what no page of ours says is cut off: 1008, against the rules.
const refused_code = 1008

// An answer larger than any held read gives, as a failed request: the page asks again later.
const unread = { status: 502, type: 'text/plain;charset=utf-8', body: '' } as const

// Answers go deflated from this size, as the board's drawing does (http.ts).
const compress_from_chars = 16 * 1024

export class HeldPeer {
  private readonly asks = new Map<number, AbortController>()
  private readonly headers: Headers
  private readonly base: URL
  private over = false

  constructor(
    came: Request,
    private readonly answer: HeldAnswer,
    private readonly fatal: (error: AssertionError) => void,
  ) {
    this.base = new URL(came.url)
    this.headers = new Headers(came.headers)
    for (const name of connection_headers) this.headers.delete(name)
    assert(this.base.pathname === path_held, 'a held connection comes by its own path')
    assert(!this.headers.has('upgrade'), 'a question carried is no live connection')
  }

  get asked(): number {
    assert(this.asks.size <= held_asks_max, 'a connection holds a bounded number of questions')
    assert(!this.over || this.asks.size === 0, 'a closed connection holds no question')
    return this.asks.size
  }

  // Open: the page asks from now on, and nothing is said first.
  open(peer: Peer): void {
    assert(typeof peer.send === 'function', 'a page is answered on its connection')
    assert(!this.over && this.asks.size === 0, 'a connection opens with no question')
  }

  next(peer: Peer, message: string | Buffer): void {
    assert(typeof peer.send === 'function', 'a page is answered on its connection')
    if (this.over) return

    const said = typeof message === 'string' ? held_said_read(message) : null

    if (said === null) return this.refuse(peer, 'Say only what a page of the board says.')

    if ('ping' in said) return void peer.send(held_pong)

    if ('gone' in said) return this.forget(said.gone)

    if (this.asks.has(said.ask) || this.asks.size >= held_asks_max) {
      return this.refuse(peer, 'Ask a question once, and only a few at a time.')
    }

    assert(this.asks.size < held_asks_max, 'there is room for this question')
    void this.ask(peer, said.ask, said.path).catch((error: unknown) => {
      if (error instanceof AssertionError) this.fatal(error)
      else throw error
    })
  }

  // The connection closed: every question on it is given up, as a request is when its page goes.
  close(): void {
    assert(this.asks.size <= held_asks_max, 'a connection held a bounded number of questions')
    this.over = true
    for (const gone of this.asks.values()) gone.abort()
    this.asks.clear()
    assert(this.asked === 0, 'a closed connection holds nothing')
  }

  private forget(id: number): void {
    assert(Number.isSafeInteger(id) && id > 0, 'a question is named by its number')
    const gone = this.asks.get(id)
    this.asks.delete(id)
    gone?.abort()
    assert(!this.asks.has(id), 'a question given up is not answered')
  }

  private refuse(peer: Peer, reason: string): void {
    assert(reason.length > 0 && reason.length <= 123, 'a close reason fits its frame')
    this.close()
    peer.close(refused_code, reason)
  }

  private async ask(peer: Peer, id: number, path: string): Promise<void> {
    const gone = new AbortController()
    this.asks.set(id, gone)
    const url = new URL(path, this.base)
    assert(url.origin === this.base.origin, 'a question stays with the board it came to')
    const request = new Request(url, { headers: this.headers, signal: gone.signal })
    assert(request.method === 'GET', 'a held question only reads')
    const { status, type, body } = await answer_read(this.answer, request)

    // Given up meanwhile, or the connection closed: nobody waits for it.
    if (this.over || this.asks.get(id) !== gone) return

    this.asks.delete(id)
    peer.send(held_answer_encode(id, status, type, body), body.length >= compress_from_chars)
  }
}

async function answer_read(answer: HeldAnswer, request: Request) {
  assert(request.method === 'GET', 'only a read is answered here')
  let response: Response

  try {
    response = await answer(request)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return { status: 500, type: unread.type, body: '' }
  }

  const status = response.status
  assert(status >= 200 && status <= 599, 'a held question is answered, never upgraded')
  const body = await response.text().catch(() => null)

  if (body === null || body.length > held_answer_chars_max) return unread

  // A type longer than any the board gives is left out, and the page reads the body as text.
  const type = response.headers.get('content-type') ?? ''
  return { status, type: type.length <= held_type_chars_max ? type : '', body }
}
