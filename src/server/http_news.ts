// A held read of a list. A page asked for the boards, for what Home tells and for the workflows
// every few seconds, and showed a change as late as that. Now it names the version it shows
// (`?since=`, shared/news.ts) and is answered as soon as the list differs. The bell says when to
// look. What rings none, a page renamed on a canvas or an ask grown old, is found by looking
// again as often as a page used to ask, so nothing is shown later than it was (formal/News.tla).

import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import { news_encode, news_unchanged, news_version_valid } from '../shared/news'
import { sha256 } from './board_pictures'
import type { ChangeBell } from './change_bell'
import { time_real, type Time } from '../shared/time'
import { body_grant, body_signal, json_error } from './http_body'
import { wait_for_change } from './http_wait'

type Waits = {
  readonly held_ms: number

  // How long a change nothing rang for may wait, and how long one that rang waits for those that
  // come with it: an agent's answer is several writes.
  readonly recheck_ms: number
  readonly settle_ms: number
}

export const news_waits: Waits = { held_ms: chat_wait_ms, recheck_ms: 3000, settle_ms: 40 }

export async function news_get(
  request: Request,
  bell: ChangeBell,
  read: () => Response,
  waits = news_waits,
): Promise<Response> {
  assert(request.method === 'GET', 'a list is only read here')
  const since = new URL(request.url).searchParams.get('since')

  if (since === null) return (await list_read(read)).answer()

  if (!news_version_valid(since)) {
    return json_error(400, 'invalid_since', 'Name the version of the list you have.')
  }

  const look = async () => {
    const list = await list_read(read)
    return list.version === since ? null : list.answer()
  }
  return (await held_look(request, bell, look, waits)) ?? json_text(news_unchanged(since))
}

// Looks until there is something to answer, and gives up with null: at the bound every held
// read has, when the reader goes, or when no more may wait. Each turn waits, so it ends.
export async function held_look(
  reader: Request | AbortSignal,
  bell: ChangeBell,
  look: () => Promise<Response | null>,
  waits = news_waits,
): Promise<Response | null> {
  assert(waits.settle_ms > 0 && waits.recheck_ms > waits.settle_ms, 'a held read yields')
  assert(Number.isFinite(waits.held_ms) && waits.held_ms > 0, 'a held read ends')
  const signal = reader instanceof Request ? body_signal(reader) : reader
  const time = reader instanceof Request ? body_grant(reader)?.time ?? time_real : time_real
  const ends_ms = time.now_ms() + waits.held_ms

  for (;;) {
    const answer = await look()
    const left_ms = ends_ms - time.now_ms()
    if (answer !== null || left_ms <= 0 || signal.aborted) return answer

    const woken = await wait_for_change(reader, bell, Math.min(left_ms, waits.recheck_ms))
    if (woken === 'refused') return null
    if (woken === 'changed') await pause(signal, waits.settle_ms, time)
    if (signal.aborted) return null
  }
}

// A refusal goes as it is: it is not a list, and has no version.
async function list_read(read: () => Response) {
  const response = read()
  assert(!response.bodyUsed, 'a list is read once')
  if (!response.ok) return { version: null, answer: () => response }

  const body = await response.text()
  const version = sha256(new TextEncoder().encode(body)).slice(0, 16)
  assert(news_version_valid(version), 'a list has a version')
  return { version, answer: () => json_text(news_encode(version, body)) }
}

function json_text(text: string): Response {
  assert(text.startsWith('{"version":"'), 'a list goes out under its version')
  const headers = { 'content-type': 'application/json;charset=utf-8', 'cache-control': 'no-store' }
  return new Response(text, { headers })
}

function pause(signal: AbortSignal, ms: number, time: Time): Promise<void> {
  assert(ms > 0 && ms < 1000, 'a change waits hardly at all for the next')
  if (signal.aborted) return Promise.resolve()

  return new Promise<void>((resolve) => {
    const done = () => {
      time.timeout_clear(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = time.timeout_set(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}
