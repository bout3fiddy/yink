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
import { binding_headers, leaked_text, private_credential_refusal } from './whiteboard_scope'

export const draft_pace_ms = 150
const stream_bytes_max = reply_size_bytes_max * 2
const protocol_text = String(whiteboard_protocol)

const ack_check = `yink whiteboard-poll --protocol ${protocol_text} --binding <file> --json`

type Chunks = AsyncIterable<Uint8Array | string>
type Publication =
  | { phase: 'receiving' | 'dirty' }
  | { phase: 'writing' | 'draining'; done: Promise<unknown> }

async function stream_read(input: Chunks, on_piece: (text: string) => void): Promise<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let raw_bytes = 0
  let seen_text = false

  for await (const chunk of input) {
    raw_bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength
    if (raw_bytes > stream_bytes_max) return ''

    let piece: string
    if (typeof chunk === 'string') {
      piece = chunk
    } else {
      try {
        piece = decoder.decode(chunk, { stream: true })
      } catch {
        return ''
      }
    }
    text += piece
    if (!seen_text && /\S/u.test(piece)) seen_text = true
    on_piece(text)
    if (seen_text && Buffer.byteLength(text.trim()) > reply_size_bytes_max) return ''
  }

  try {
    return (text + decoder.decode()).trim()
  } catch {
    return ''
  }
}

const ack_attempts_max = 3
const ack_retry_ms = 200

type Fields = { message?: string; draft?: string }

type AckTell = (state: string, fields?: Fields) => Promise<ApiAnswer>

const ack_unavailable = (answer: ApiAnswer): boolean =>
  answer.kind === 'answer' && answer.status === 503

const ack_confirmed = (answer: ApiAnswer): boolean =>
  answer.kind === 'answer' && answer.status >= 200 && answer.status < 300

const ack_retryable = (answer: ApiAnswer): boolean =>
  answer.kind === 'unreachable' || ack_unavailable(answer)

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

  if (reached && answer.kind === 'unreachable' && !answer.sent) {
    return { kind: 'unreachable', sent: true }
  }
  return answer
}

async function ack_recover(
  tell: AckTell,
  received: ApiAnswer,
  working: ApiAnswer,
): Promise<ApiAnswer | null> {
  if (ack_confirmed(received) || ack_confirmed(working)) return null
  if (!ack_retryable(received) && !ack_retryable(working)) return null

  const received_again = await tell('received')
  const working_again = await tell('working')
  if (ack_confirmed(received_again) || ack_confirmed(working_again)) return null
  if (ack_retryable(received_again)) return received_again
  return ack_retryable(working_again) ? working_again : null
}

export const ack_delivery = (
  port: number,
  route: string,
  body: string | null,
  headers: Record<string, string>,
): Promise<ApiAnswer> =>
  body === null ? api_request(port, route, body, headers) : ack_request(port, route, body, headers)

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
    return refusal(answer)
  }

  return unconfirmed(ack_check, !reached)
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
  const received = await tell('received')
  const working = await tell('working')
  let text = ''
  let shown = ''
  let failed: ApiAnswer | null = null
  const stream: { current: Publication } = { current: { phase: 'receiving' } }
  const show = () => {
    if (failed !== null || stream.current.phase !== 'dirty') return

    const draft = text.trimEnd()
    if (draft === shown || draft === '' || leaked_text(draft) || !reply_text_valid(draft)) return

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

  const problem = leaked_text(message)
    ? private_credential_refusal
    : message === '' || !reply_text_valid(message)
      ? 'The answer piped in is up to 16 KiB of text.'
      : null

  if (problem !== null) {
    return failure('usage_error', problem, {
      action: 'fix_usage',
      command: 'yink whiteboard-ack --help',
    })
  }

  const blocked = await ack_recover(tell, received, working)
  const outcome = await answer_finish(port, route, binding, event, message, refusal)
  if (blocked !== null && outcome.kind === 'failure' && outcome.code === 'invalid_transition') {
    return refusal(blocked)
  }
  return outcome
}
