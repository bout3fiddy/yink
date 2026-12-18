// A page's sound goes to the models on this computer that say when it asks for something
// (tools/auto_send.py), and their answer comes back on the same request. Nothing is kept, and
// nothing leaves the computer. The first to ask finds them away, and they are started.

import { spawn } from 'node:child_process'
import path from 'node:path'
import type { Time } from '../shared/time'
import { assert } from '../shared/assert'
import { repo_root } from '../cli/board_process'
import { body_read, body_revoked, body_timeout, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export const auto_send_path = '/api/autosend'
const body_bytes_max = 256 * 1024
const worker_timeout_ms = 4000
const start_again_ms = 60_000
let started_ms = -Infinity

const worker_port = () => Number(process.env.AUTO_SEND_PORT ?? 7791)

// They run on Apple silicon only. Elsewhere, and while they load, the page goes by the quiet alone.
function worker_start(time: Time): void {
  assert(start_again_ms > worker_timeout_ms, 'one start is given time before another')
  const able = process.platform === 'darwin' && process.arch === 'arm64'

  if (!able || process.env.AUTO_SEND_PORT === '0') return

  const now = time.elapsed_ms()
  if (now - started_ms < start_again_ms) return

  started_ms = now
  const program = path.join(repo_root, 'tools', 'auto_send.py')
  assert(path.isAbsolute(program), 'the models are started by their whole path')
  const child = spawn('uv', ['run', '--script', program], { detached: true, stdio: 'ignore' })
  child.on('error', () => undefined)
  child.unref()
}

export async function auto_send_route(request: Request, time: Time): Promise<Response> {
  assert(new URL(request.url).pathname === auto_send_path, 'only its own path comes here')
  assert(body_bytes_max > 0, 'a page gives a bounded piece of sound')

  if (request.method !== 'POST') return json_error(405, 'method_not_allowed', 'Use POST.')

  const body = await body_read(request, body_bytes_max)

  if (!body.ok) return body.response

  const { signal, cancel } = body_timeout(request, worker_timeout_ms, time)
  try {
    const answer = await fetch(`http://127.0.0.1:${worker_port()}/`, {
      method: 'POST',
      body: JSON.stringify(body.value),
      headers: { 'content-type': 'application/json' },
      signal,
    })
    return json_no_store(await answer.json())
  } catch {
    return body_revoked(request) ?? (
      worker_start(time),
      json_error(503, 'auto_send_away', 'The models are starting, or cannot run here.')
    )
  } finally { cancel?.() }
}
