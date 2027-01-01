import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import { news_encode, news_unchanged, news_version_valid } from '../shared/news'
import { sha256 } from './board_pictures'
import type { ChangeBell } from './change_bell'
import { elapsed_held_ms, time_real } from '../shared/time'
import { body_grant, json_error } from './http_body'
import { wait_for_change } from './http_wait'

type Waits = {
  readonly held_ms: number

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

export async function held_look(
  reader: Request | AbortSignal,
  bell: ChangeBell,
  look: () => Promise<Response | null>,
  waits = news_waits,
): Promise<Response | null> {
  assert(waits.settle_ms > 0 && waits.recheck_ms > waits.settle_ms, 'a held read yields')
  assert(Number.isFinite(waits.held_ms) && waits.held_ms > 0, 'a held read ends')
  const grant = reader instanceof Request ? body_grant(reader) : undefined
  const signal = reader instanceof Request ? reader.signal : reader
  const live = () => !signal.aborted && grant?.live !== false
  const time = grant?.time ?? time_real
  const ends_ms = elapsed_held_ms(time) + waits.held_ms

  for (;;) {
    const answer = await look()
    const left_ms = ends_ms - elapsed_held_ms(time)
    if (answer !== null || left_ms <= 0 || !live()) return answer

    const woken = await wait_for_change(reader, bell, Math.min(left_ms, waits.recheck_ms))
    if (woken === 'refused') return await look()
    if (woken === 'changed') {
      await wait_for_change(reader, { watch: () => () => {} }, waits.settle_ms)
    }
    if (!live()) return null
  }
}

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
