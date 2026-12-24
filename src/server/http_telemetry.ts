// A page's batch of taps (shared/telemetry.ts), kept by this Mac alone (telemetry_store.ts). Only
// the person's own devices reach here: http.ts checks them, and a guest is refused. A batch that
// is not one is refused whole; a record that is not one is counted as dropped. A Mac with no
// store, a test's, takes the batch and keeps nothing.

import { history_max, attempt_read, type Attempt } from '../shared/line_history'
import { assert } from '../shared/assert'
import { telemetry_batch_parse, telemetry_body_bytes_max } from '../shared/telemetry'
import { body_read, json_error } from './http_body'
import type { TelemetryStore } from './telemetry_store'

export async function telemetry_route(
  request: Request,
  store: TelemetryStore | undefined,
  now_ms: () => number,
  history?: (failed: Attempt[], recovered: Attempt) => boolean,
): Promise<Response> {
  if (request.method !== 'POST') return json_error(405, 'post_only', 'Send telemetry with POST.')

  const body = await body_read(request, telemetry_body_bytes_max)

  if (!body.ok) return body.response

  if (body.value && typeof body.value === 'object' && 'failures' in body.value) {
    return history_accept(body.value, store, now_ms(), history)
  }
  const batch = telemetry_batch_parse(body.value, now_ms())

  if (typeof batch === 'string') return json_error(400, 'not_a_batch', batch)

  const accepted = store?.accept(batch.records, batch.dropped) ?? null

  if (accepted?.kind === 'busy') {
    return json_error(429, 'telemetry_busy', 'Too many taps this minute. Send fewer, later.')
  }

  assert(accepted === null || accepted.kept <= batch.records.length, 'no more kept than sent')
  assert(accepted === null || accepted.kept + accepted.refused === batch.records.length, 'counted')
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
}

function history_accept(
  body: { failures: unknown; recovered?: unknown },
  store: TelemetryStore | undefined,
  now: number,
  keep?: (failed: Attempt[], recovered: Attempt) => boolean,
): Response {
  const invalid = () => json_error(400, 'invalid_history', 'Invalid connection history.')
  const list = body.failures
  // None failed, most often: the line's own opening is told all the same.
  if (!Array.isArray(list) || list.length > history_max) return invalid()
  if (store && !store.reserve_history(list.length + 1)) {
    return json_error(429, 'telemetry_busy', 'Too many records this minute.')
  }
  const recovered = attempt_read(body.recovered, now)
  if (recovered?.why !== 'open' || recovered.stage !== 'open') return invalid()
  const failed: Attempt[] = []
  for (const entry of list) {
    const one = attempt_read(entry, now)
    if (!one || one.why === 'open' || one.stage === 'open') return invalid()
    failed.push(one)
  }
  assert(failed.length === list.length, 'only a complete batch can be acknowledged')
  assert(failed.length + 1 <= history_max + 1, 'one recovery follows the bounded failures')
  if (!keep?.(failed, recovered)) return json_error(503, 'unavailable', 'History unavailable.')
  return new Response(null, {
    status: 204, headers: { 'cache-control': 'no-store', 'x-yink-history': 'kept' },
  })
}
