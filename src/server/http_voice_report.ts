// What a device saw of a microphone that gave it only silence, written to the log as one line
// for whoever finds out why (2026-12-13: an iPhone back from another app recorded nothing, a
// microphone opened by the press as much as one opened before it, until the page was loaded
// again). Only the person's own devices reach here (`http.ts` checks them); nothing is kept.

import { assert } from '../shared/assert'
import { voice_report_bytes_max } from '../shared/chat_voice'
import { body_read, json_error } from './http_body'

export async function voice_report_route(
  request: Request,
  log: (line: string) => void,
): Promise<Response> {
  if (request.method !== 'POST') {
    return json_error(405, 'post_only', 'Send a microphone report with POST.')
  }

  const body = await body_read(request, voice_report_bytes_max)

  if (!body.ok) return body.response

  if (typeof body.value !== 'object' || body.value === null || Array.isArray(body.value)) {
    return json_error(400, 'not_a_report', 'A microphone report is one JSON object.')
  }

  // JSON writes no line break of its own, nor one it was sent: the report stays one line.
  const line = JSON.stringify(body.value)
  assert(!/[\n\r]/.test(line), 'a report is one line')
  assert(line.length <= 6 * voice_report_bytes_max, 'a report is bounded by its body')
  log(`voice: a silent microphone ${line}`)
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}
