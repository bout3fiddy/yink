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
  const tell = (state: string, fields: { message?: string; draft?: string } = {}) =>
    api_request(port, route, JSON.stringify({ event, state, ...fields }), binding_headers(binding))

  // From wherever the request stands, to working. A step already taken is refused, and is no
  // matter: if the request is not this agent's to answer, the answer itself is refused below.
  await tell('received')
  await tell('working')
  let text = ''
  let shown = ''
  const stream: { current: Publication } = { current: { phase: 'receiving' } }
  const show = () => {
    if (stream.current.phase !== 'dirty') return

    const draft = text.trimEnd()
    if (draft === shown || draft === '' || !reply_text_valid(draft)) return

    shown = draft
    const done = tell('working', { draft }).finally(() => {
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
