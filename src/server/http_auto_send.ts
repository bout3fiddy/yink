// A page's sound goes to the models on this computer that say when it asks for something
// (tools/auto_send.py), and their answer comes back on the same request. Nothing is kept, and
// nothing leaves the computer. The first to ask finds them away, and they are started.

import { spawn } from 'node:child_process'
import path from 'node:path'
import type { Time } from '../shared/time'
import { assert } from '../shared/assert'
import { repo_root } from '../cli/board_process'
import { grant_open, type Grant } from './grant'
import { body_read, body_revoked, body_timeout, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import { worker_open, type Run as WorkerRun, type Worker } from './supervisor'

export const auto_send_path = '/api/autosend'
const body_bytes_max = 256 * 1024
const worker_timeout_ms = 4000
const start_again_ms = 60_000

let owner: Grant | null = null
let worker: Worker | null = null
let current_run: WorkerRun | null = null

const worker_port = () => Number(process.env.AUTO_SEND_PORT ?? 7791)

function voice_kill(pid: number | undefined): void {
  assert(pid === undefined || (Number.isInteger(pid) && pid > 0), 'a child pid is positive')
  assert(start_again_ms > worker_timeout_ms, 'one start is given time before another')
  if (pid === undefined) return

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    // Gone already.
  }
}

// They run on Apple silicon only. Elsewhere, and while they load, the page goes by the quiet alone.
function worker_start(time: Time): void {
  assert(start_again_ms > worker_timeout_ms, 'one start is given time before another')
  const able = process.platform === 'darwin' && process.arch === 'arm64'

  if (!able || process.env.AUTO_SEND_PORT === '0') return

  if (worker !== null) {
    // A worker that rested after an earlier answer is re-armed now that a request missed it.
    if (worker.step_ms === null) current_run?.step()
    return
  }

  const program = path.join(repo_root, 'tools', 'auto_send.py')
  assert(path.isAbsolute(program), 'the models are started by their whole path')
  if (owner === null || !owner.live || owner.time !== time) {
    owner?.end()
    owner = grant_open({ kind: 'worker', id: 'auto_send', time })
  }
  let opened: Worker | null = null
  opened = worker_open(owner, 'voice', start_again_ms, (run) => {
    current_run = run
    const child = spawn('uv', ['run', '--script', program], { detached: true, stdio: 'ignore' })
    child.unref()
    const gone = () => {
      const live = run.grant.live
      if (current_run === run) current_run = null
      if (live && worker === opened) worker = null
      run.exited()
    }
    child.once('error', gone)
    child.once('exit', gone)
    return () => voice_kill(child.pid)
  })
  worker = opened
}

// What a page's ear sends (client/auto_ear.ts) and the models read (tools/auto_send.py): the one
// page its sound belongs to, whether its message was taken, and the sound itself. Refused here,
// where the body is known to be the caller's own mistake, rather than sent on to fail as if the
// models were away or starting.
const sound_base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

const sound_form = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const { page, taken, sound } = value as Record<string, unknown>
  return (
    typeof page === 'string' && page.length > 0 &&
    typeof sound === 'string' && sound_base64.test(sound) &&
    (taken === undefined || typeof taken === 'boolean')
  )
}

export async function auto_send_route(request: Request, time: Time): Promise<Response> {
  assert(new URL(request.url).pathname === auto_send_path, 'only its own path comes here')
  assert(body_bytes_max > 0, 'a page gives a bounded piece of sound')

  if (request.method !== 'POST') return json_error(405, 'method_not_allowed', 'Use POST.')

  const body = await body_read(request, body_bytes_max)

  if (!body.ok) return body.response
  if (!sound_form(body.value)) {
    return json_error(400, 'invalid_sound', 'Send the page, its taken flag and its sound.')
  }

  const { signal, cancel } = body_timeout(request, worker_timeout_ms, time)
  try {
    const answer = await fetch(`http://127.0.0.1:${worker_port()}/`, {
      method: 'POST',
      body: JSON.stringify(body.value),
      headers: { 'content-type': 'application/json' },
      signal,
    })
    current_run?.step()
    current_run?.rest()
    return json_no_store(await answer.json())
  } catch {
    return body_revoked(request) ?? (
      worker_start(time),
      json_error(503, 'auto_send_away', 'The models are starting, or cannot run here.')
    )
  } finally { cancel?.() }
}
