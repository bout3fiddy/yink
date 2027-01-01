import { assert } from '../shared/assert'
import { board_id_pattern, board_query } from '../shared/board_session'
import {
  document_hash_pattern,
  fetch_wait_ms_max,
  header_document_hash,
  path_drawing_png,
  path_pairing,
  path_status,
  status_timeout_ms,
} from '../shared/constants'
import type { DaemonStatus } from '../server/http'
import type { Pairing } from '../server/pairing'
import { process_is_board, server_state_read, type ServerState } from '../server/server_state'

export type Found =
  | { kind: 'running'; status: DaemonStatus }
  | { kind: 'not_running' }
  | { kind: 'not_responding'; state: ServerState }

export type ImageFetched =
  | { kind: 'image'; bytes: Uint8Array; document_hash: string }
  | { kind: 'empty' }
  | { kind: 'unknown_session' }
  | { kind: 'stale' }
  | { kind: 'unreachable' }

let request_never_sent = false

export function take_request_never_sent(): boolean {
  const never_sent = request_never_sent
  request_never_sent = false
  return never_sent
}

export async function board_find(data_directory: string, signal?: AbortSignal): Promise<Found> {
  request_never_sent = false
  const recorded = server_state_read(data_directory)
  const state = recorded ?? server_state_read(data_directory, { second_name: true })
  if (
    state === null ||
    (recorded === null && (state.pid === process.pid || !process_is_board(state.pid)))
  ) return { kind: 'not_running' }
  const status = await status_get(state.port, signal)
  if (status !== null && status.pid === state.pid) return { kind: 'running', status }
  if (state.pid === process.pid || !process_is_board(state.pid)) return { kind: 'not_running' }
  return { kind: 'not_responding', state }
}

const bounded_signal = (ms: number, signal?: AbortSignal) => signal
  ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)

async function status_get(port: number, signal?: AbortSignal): Promise<DaemonStatus | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path_status}?server=1`, {
      redirect: 'error',
      signal: bounded_signal(status_timeout_ms, signal),
    })
    if (!response.ok) return null
    const status = await response.json() as DaemonStatus
    if (status.app !== 'tldraw-sync' || status.port !== port) return null
    if (!Number.isSafeInteger(status.pid) || status.pid <= 0) return null
    if (status.session !== null && !board_id_pattern.test(status.session)) return null
    return status
  } catch {
    return null
  }
}

export async function pairing_get(port: number): Promise<Pairing | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path_pairing}`, {
      signal: AbortSignal.timeout(status_timeout_ms),
    })
    return response.ok ? await response.json() as Pairing : null
  } catch {
    return null
  }
}

export type ApiAnswer =
  | { kind: 'answer'; status: number; body: Record<string, unknown> }
  | { kind: 'unreachable'; sent: boolean }

export async function api_request(
  port: number,
  pathname: string,
  body: string | null,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<ApiAnswer> {
  assert(pathname.startsWith('/api/'), 'only the board API is asked')
  request_never_sent = false
  let response: Response
  try {
    response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method: body === null ? 'GET' : 'POST',
      headers: body === null ? headers : { ...headers, 'content-type': 'application/json' },
      redirect: 'error',
      body,
      signal: bounded_signal(status_timeout_ms * 10, signal),
    })
  } catch (error) {
    return { kind: 'unreachable', sent: request_sent(error) }
  }
  let parsed: unknown = null
  try {
    parsed = await response.json()
  } catch {
    parsed = null
  }
  const object = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  const answer = object ? parsed as Record<string, unknown> : {}
  return { kind: 'answer', status: response.status, body: answer }
}

export function request_sent(error: unknown): boolean {
  const direct = error as { cause?: unknown } | null
  const inner = direct?.cause as { cause?: unknown } | null
  const seen = [error, direct?.cause, inner?.cause]
  const sent = !seen.some((one) => {
    const mark = one as { code?: unknown; message?: unknown } | null
    return [mark?.code, mark?.message].some(
      (said) => typeof said === 'string' && said.includes('ECONNREFUSED'),
    )
  })
  request_never_sent = !sent
  return sent
}

export async function image_fetch(port: number, session: string): Promise<ImageFetched> {
  let response: Response
  try {
    response = await fetch(`http://127.0.0.1:${port}${path_drawing_png}?${board_query(session)}`, {
      signal: AbortSignal.timeout(fetch_wait_ms_max + status_timeout_ms),
    })
  } catch {
    return { kind: 'unreachable' }
  }
  if (response.status === 404) {
    const json = response.headers.get('content-type')?.startsWith('application/json')
    return { kind: json ? 'unknown_session' : 'empty' }
  }
  if (response.status !== 200) return { kind: 'stale' }

  const document_hash = response.headers.get(header_document_hash) ?? ''
  let body: ArrayBuffer
  try {
    body = await response.arrayBuffer()
  } catch {
    return { kind: 'unreachable' }
  }
  const bytes = new Uint8Array(body)
  assert(document_hash_pattern.test(document_hash), 'an image names its document')
  assert(bytes.byteLength > 0, 'an image is never empty')
  return { kind: 'image', bytes, document_hash }
}
