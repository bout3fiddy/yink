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
import { unconfirmed } from './commands'
import { failure, success, type Outcome } from './output'
import { binding_headers } from './whiteboard_scope'

// Often enough to read as writing; each telling is saved by the board before it is shown.
export const draft_pace_ms = 150
// Enough raw headroom for a full answer with surrounding blank lines while bounding pure padding.
const stream_bytes_max = reply_size_bytes_max * 2
const protocol_text = String(whiteboard_protocol)

// What to read after an answer whose reply never came: the request as the board still holds
// it, before it is repeated.
const ack_check = `yink whiteboard-poll --protocol ${protocol_text} --binding <file> --json`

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

// The board saves the finished answer before it answers, so only the board's own refusal
// refuses it. A reply lost after the connection was made, a failure the board itself may not
// have carried out, or a receipt that does not name this event leaves the save unknown,
// however the earlier tells of this same answer went: what the board still holds is read
// before the answer is repeated. Only a request that never left this machine failed without
// writing anything, and that is the refusal it gets.
async function answer_finish(
  port: number,
  route: string,
  binding: Binding,
  event: string,
  message: string,
  refusal: (answer: ApiAnswer) => Outcome,
): Promise<Outcome> {
  const headers = binding_headers(binding)
  const body = JSON.stringify({ event, state: 'updated', message })
  let answer = await api_request(port, route, body, headers)
  let reached = answer.kind === 'answer' || answer.sent

  for (
    let attempt = 1;
    attempt < ack_attempts_max && answer.kind === 'answer' && answer.status === 503;
    attempt++
  ) {
    await sleep(ack_retry_ms * 2 ** (attempt - 1))
    answer = await api_request(port, route, body, headers)
    reached = reached || answer.kind === 'answer' || answer.sent
  }

  if (answer.kind === 'answer' && answer.status >= 400 && answer.status < 500) {
    return refusal(answer)
  }

  const receipt = answer.kind === 'answer' && answer.status === 200 ? answer.body : null

  if (
    receipt !== null &&
    receipt.session === binding.session &&
    receipt.event === event &&
    receipt.state === 'updated'
  ) {
    const data = { session: binding.session, event, state: 'updated' }
    return success('acknowledged', JSON.stringify(data), binding.session, data)
  }

  if (answer.kind === 'unreachable' && !reached) {
    // The request never left this machine, so nothing was written.
    return refusal(answer)
  }

  return unconfirmed(ack_check)
}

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

  return answer_finish(port, route, binding, event, message, refusal)
}
