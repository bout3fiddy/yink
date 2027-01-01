import { time_real } from '../shared/time'
import { assert } from '../shared/assert'
import {
  update_in_flight,
  update_launch,
  update_lock_unreadable,
  update_record_or_lock,
  update_record_read,
  update_record_write,
  update_refused,
  updating_ms_max,
  version_here,
  version_latest,
  version_newer,
  version_valid,
  type UpdateRecord,
} from '../cli/update'
import { body_discard, body_grant, body_revoked, body_wait, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export const update_path = '/api/update'

const latest_fresh_ms = 30 * 60 * 1000

const done_shown_ms = 60 * 60 * 1000
const failed_shown_ms = 24 * 60 * 60 * 1000

export type UpdateState = 'idle' | 'updating' | 'done' | 'failed'
export type UpdateAnswer = {
  readonly version: string
  readonly latest: string | null
  readonly refused: string | null
  readonly state: UpdateState
  readonly from: string | null
  readonly words: string | null
}

type Latest = { version: string | null; at_ms: number }
type Lookup =
  | { phase: 'idle'; latest: Latest | null }
  | { phase: 'reading'; latest: Latest | null; pending: Promise<void> }

let lookup: Lookup = { phase: 'idle', latest: null }

function latest_ask(now_ms: number): Promise<void> {
  assert(Number.isSafeInteger(now_ms), 'asked at a moment')
  if (lookup.phase === 'reading') return lookup.pending
  const latest = lookup.latest
  const pending = version_latest().then((version) => {
    assert(version === null || version_valid(version), 'a release has a version of three numbers')
    const next =
      version === null && latest === null
        ? null
        : { version: version ?? latest?.version ?? null, at_ms: now_ms }
    lookup = { phase: 'idle', latest: next }
  })
  lookup = { phase: 'reading', latest, pending }
  return pending
}

export function update_answer(
  record: UpdateRecord | null,
  known: string | null,
  refused: string | null,
  now_ms: number,
): UpdateAnswer {
  assert(known === null || version_valid(known), 'a release has a version of three numbers')
  const base = { version: version_here, latest: known, refused, from: null, words: null }
  const age_ms = record === null ? Infinity : now_ms - record.at_ms
  const aged = age_ms >= 0
  assert(record === null || version_valid(record.to), 'an update goes to a release')

  if (update_in_flight(record, now_ms) && record.to !== version_here) {
    return { ...base, latest: record.to, state: 'updating' }
  }

  if (aged && record !== null && record.to === version_here && age_ms < done_shown_ms) {
    return { ...base, state: 'done', from: record.from }
  }

  const stuck = record?.state === 'updating'
  const failed = record?.state === 'failed' || stuck

  const recent = stuck ? age_ms > -updating_ms_max : aged
  if (
    record !== null &&
    failed &&
    record.from === version_here &&
    recent &&
    age_ms < failed_shown_ms
  ) {
    const words = stuck
      ? 'The update did not finish.'
      : (record.words ?? 'The update did not finish.')
    return { ...base, state: 'failed', words }
  }

  return { ...base, state: 'idle' }
}

function answer_updating(known: string | null, refused: string | null): UpdateAnswer {
  return {
    version: version_here,
    latest: known,
    refused,
    state: 'updating',
    from: null,
    words: null,
  }
}

function update_answer_now(
  now_ms: number,
  known: string | null,
  refused: string | null,
): UpdateAnswer {
  if (update_lock_unreadable()) return answer_updating(known, refused)
  return update_answer(update_record_or_lock(undefined, now_ms), known, refused, now_ms)
}

function update_start(to: string, after_ms: number, who: string): Response {
  assert(version_valid(to) && version_newer(to, version_here), 'an update goes to a newer release')
  assert(Number.isSafeInteger(after_ms), 'update start is stamped at a moment')
  if (update_lock_unreadable()) return json_no_store(answer_updating(to, null))
  const record: UpdateRecord = { state: 'updating', from: version_here, to, at_ms: after_ms }
  update_record_write(record)
  console.error(`update: ${version_here} to ${to}, asked by ${who}`)
  try {
    update_launch(record.at_ms)
  } catch (error) {
    try {
      update_record_write({ ...record, state: 'failed', words: 'The update did not start.' })
    } catch {
    }
    throw error
  }
  return json_no_store(update_answer(update_record_read(), to, null, after_ms))
}

export async function update_route(request: Request, writer: boolean, who: string) {
  const time = body_grant(request)?.time ?? time_real
  const now_ms = time.now_ms()
  const elapsed_ms = time.elapsed_ms()
  assert(who.length > 0, 'the asker is named for the log')

  if (request.method === 'GET') {
    const fresh = new URL(request.url).searchParams.get('fresh') === '1'

    if (fresh || lookup.latest === null) await body_wait(request, latest_ask(elapsed_ms))
    else if (elapsed_ms - lookup.latest.at_ms > latest_fresh_ms) void latest_ask(elapsed_ms)

    const answered_ms = time.now_ms()
    const answer = update_answer_now(
      answered_ms,
      lookup.latest?.version ?? null,
      update_refused(),
    )
    return json_no_store(answer)
  }

  await body_discard(request)

  if (request.method !== 'POST') {
    return json_error(405, 'method_not_allowed', 'Use GET to read, and POST to update.')
  }

  if (!writer) return json_error(403, 'unpaired', 'Only a paired device updates the computer.')

  const denied = body_revoked(request)
  if (denied) return denied
  const refused = update_refused()

  if (refused !== null) return json_error(409, 'update_refused', refused)

  const now = update_answer_now(now_ms, lookup.latest?.version ?? null, null)

  if (now.state === 'updating') return json_no_store(now)

  await body_wait(request, latest_ask(elapsed_ms))
  const revoked = body_revoked(request)
  if (revoked) return revoked
  const to = lookup.latest?.version ?? null

  if (to === null) {
    return json_error(503, 'latest_unknown', 'The latest release did not answer. Try again.')
  }

  const after_ms = time.now_ms()
  const again = update_answer_now(after_ms, to, null)

  if (again.state === 'updating') return json_no_store(again)

  if (!version_newer(to, version_here)) {
    return json_error(409, 'up_to_date', `On ${version_here}, the latest.`)
  }

  return update_start(to, after_ms, who)
}
