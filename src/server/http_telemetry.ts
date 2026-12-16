// A page's batch of taps (shared/telemetry.ts), kept by this Mac alone (telemetry_store.ts). Only
// the person's own devices reach here: http.ts checks them, and a guest is refused. A batch that
// is not one is refused whole; a record that is not one is counted as dropped. A Mac with no
// store, a test's, takes the batch and keeps nothing.

import { assert } from '../shared/assert'
import { telemetry_batch_parse, telemetry_body_bytes_max } from '../shared/telemetry'
import { body_read, json_error } from './http_body'
import type { TelemetryStore } from './telemetry_store'

export async function telemetry_route(
  request: Request,
  store: TelemetryStore | undefined,
  now_ms: () => number,
): Promise<Response> {
  if (request.method !== 'POST') return json_error(405, 'post_only', 'Send telemetry with POST.')

  const body = await body_read(request, telemetry_body_bytes_max)

  if (!body.ok) return body.response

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
