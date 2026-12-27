// An answer told as it is written. The agent's words are piped in as they are produced; the
// board's chat shows them growing, and what has arrived when the pipe closes is the answer.
// The person reads the first words while the rest is still on its way.

import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import {
  reply_size_bytes_max,
  reply_text_valid,
  whiteboard_path,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import { sleep } from '../runtime/runtime'
import { api_request, type ApiAnswer } from './board_client'
import { failure, success, type Outcome } from './output'
import { binding_headers } from './whiteboard_scope'

// Often enough to read as writing; each telling is saved by the board before it is shown.
export const draft_pace_ms = 150
// Enough raw headroom for a full answer with surrounding blank lines while bounding pure padding.
const stream_bytes_max = reply_size_bytes_max * 2

type Chunks = AsyncIterable<Uint8Array | string>
type Publication =
  | { phase: 'receiving' | 'dirty' }
  | { phase: 'writing' | 'draining'; done: Promise<unknown> }

async function stream_read(input: Chunks, on_piece: (text: string) => void): Promise<string> {
  const decoder = new TextDecoder('utf-8')
  let text = ''
  let raw_bytes = 0
  let seen_text = false

  for await (const chunk of input) {
    raw_bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength
    if (raw_bytes > stream_bytes_max) return ''

    const piece = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    text += piece
    if (!seen_text && /\S/u.test(piece)) seen_text = true
    on_piece(text)
    // Already too long to be an answer, whatever follows: the rest is not read.
    if (seen_text && Buffer.byteLength(text.trim()) > reply_size_bytes_max) return ''
  }

  return (text + decoder.decode()).trim()
}

const ack_attempts_max = 3
const ack_retry_ms = 200

type Fields = { message?: string; draft?: string }

type AckTell = (state: string, fields?: Fields) => Promise<ApiAnswer>

const ack_unavailable = (answer: ApiAnswer): boolean =>
  answer.kind === 'answer' && answer.status === 503

const ack_teller = (
  port: number,
  route: string,
  event: string,
  headers: Record<string, string>,
): AckTell =>
  (state, fields = {}) =>
    ack_request(port, route, JSON.stringify({ event, state, ...fields }), headers)

async function ack_request(
  port: number,
  route: string,
  body: string,
  headers: Record<string, string>,
): Promise<ApiAnswer> {
  let answer = await api_request(port, route, body, headers)

  for (
    let attempt = 1;
    attempt < ack_attempts_max && answer.kind === 'answer' && answer.status === 503;
    attempt++
  ) {
    await sleep(ack_retry_ms * 2 ** (attempt - 1))
    answer = await api_request(port, route, body, headers)
  }

  return answer
}

export const ack_delivery = (
  port: number,
  route: string,
  body: string | null,
  headers: Record<string, string>,
): Promise<ApiAnswer> =>
  body === null ? api_request(port, route, body, headers) : ack_request(port, route, body, headers)

export async function answer_stream(
  port: number,
  binding: Binding,
  event: string,
  refusal: (answer: ApiAnswer) => Outcome,
  input: Chunks = process.stdin,
): Promise<Outcome> {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const query = `protocol=${whiteboard_protocol}&${board_query(binding.session)}`
  const route = `${whiteboard_path}ack?${query}`
  const tell = ack_teller(port, route, event, binding_headers(binding))
  // From wherever the request stands, to working. A step already taken is refused, and is no
  // matter: if the request is not this agent's to answer, the answer itself is refused below.
  const receipt = await tell('received')
  if (ack_unavailable(receipt)) return refusal(receipt)
  const working = await tell('working')
  if (ack_unavailable(working)) return refusal(working)
  let text = ''
  let shown = ''
  let failed: ApiAnswer | null = null
  const stream: { current: Publication } = { current: { phase: 'receiving' } }
  const show = () => {
    if (failed !== null || stream.current.phase !== 'dirty') return

    const draft = text.trimEnd()
    if (draft === shown || draft === '' || !reply_text_valid(draft)) return

    shown = draft
    const done = tell('working', { draft }).then((answer) => {
      if (ack_unavailable(answer)) failed = answer
    }).finally(() => {
      stream.current = { phase: text.trimEnd() === shown ? 'receiving' : 'dirty' }
    })
    stream.current = { phase: 'writing', done }
  }
  const pace = setInterval(show, draft_pace_ms)
  let message: string

  try {
    message = await stream_read(input, (latest) => {
      text = latest
      if (stream.current.phase === 'receiving') stream.current.phase = 'dirty'
    })
  } finally {
    clearInterval(pace)
  }

  if (stream.current.phase === 'writing') {
    stream.current.phase = 'draining'
    await stream.current.done
  }

  if (failed !== null) return refusal(failed)
  if (message === '' || !reply_text_valid(message)) {
    return failure('usage_error', 'The answer piped in is up to 16 KiB of text.', {
      action: 'fix_usage',
      command: 'yink whiteboard-ack --help',
    })
  }

  const answer = await tell('updated', { message })

  if (answer.kind !== 'answer' || answer.status !== 200) return refusal(answer)

  const data = { session: binding.session, event, state: 'updated' }
  assert(answer.body.event === event, 'the board names the request it ended')
  return success('acknowledged', JSON.stringify(data), binding.session, data)
}
