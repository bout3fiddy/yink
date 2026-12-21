// Routes a message typed at Home to the best matching board (tools/board_route.py) on this
// computer. Nothing leaves the machine. The first request wakes the model worker lazily.

import { spawn } from 'node:child_process'
import path from 'node:path'
import type { Time } from '../shared/time'
import { assert } from '../shared/assert'
import { repo_root } from '../cli/board_process'
import { grant_open, type Grant } from './grant'
import { body_read, body_revoked, body_timeout, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import { fast_llm_route, type RoutePayload } from './board_route_llm'
import { worker_open, type Run as WorkerRun, type Worker } from './supervisor'

export const board_route_path = '/api/route'
const body_bytes_max = 64 * 1024
const worker_timeout_ms = 4000
const start_again_ms = 60_000

let owner: Grant | null = null
let worker: Worker | null = null
let current_run: WorkerRun | null = null

const worker_port = () => Number(process.env.BOARD_ROUTE_PORT ?? 7792)

function router_kill(pid: number | undefined): void {
  assert(pid === undefined || (Number.isInteger(pid) && pid > 0), 'a child pid is positive')
  assert(start_again_ms > worker_timeout_ms, 'one start is given time before another')
  if (pid === undefined) return

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    // Gone already.
  }
}

// Apple silicon runs the local MLX router; elsewhere Home falls back to the last-visited board.
function worker_start(time: Time): void {
  assert(start_again_ms > worker_timeout_ms, 'one start is given time before another')
  const able = process.platform === 'darwin' && process.arch === 'arm64'
  const port = worker_port()

  if (!able || port === 0) return

  if (worker !== null) {
    if (worker.step_ms === null) current_run?.step()
    return
  }

  const program = path.join(repo_root, 'tools', 'board_route.py')
  assert(path.isAbsolute(program), 'the router is started by its whole path')
  if (owner === null || !owner.live || owner.time !== time) {
    owner?.end()
    owner = grant_open({ kind: 'worker', id: 'board_route', time })
  }
  let opened: Worker | null = null
  opened = worker_open(owner, 'board_route', start_again_ms, (run) => {
    current_run = run
    const child = spawn(
      'uv',
      ['run', '--script', program, '--serve', '--port', String(port)],
      { detached: true, stdio: 'ignore' },
    )
    child.unref()
    const gone = () => {
      const live = run.grant.live
      if (current_run === run) current_run = null
      if (live && worker === opened) worker = null
      run.exited()
    }
    child.once('error', gone)
    child.once('exit', gone)
    return () => router_kill(child.pid)
  })
  worker = opened
}

async function health_probe(request: Request, time: Time): Promise<Response> {
  assert(request.method === 'GET', 'health probe is GET')
  assert(worker_timeout_ms > 0, 'probe has a bounded timeout')
  const port = worker_port()
  if (port === 0) return json_no_store({ ready: false })

  const { signal, cancel } = body_timeout(request, 800, time)
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/health`, { signal })
    return json_no_store(await answer.json())
  } catch {
    worker_start(time)
    return json_no_store({ ready: false })
  } finally {
    cancel?.()
  }
}

export async function board_route_route(request: Request, time: Time): Promise<Response> {
  assert(new URL(request.url).pathname === board_route_path, 'only its own path comes here')
  assert(body_bytes_max > 0, 'a route query is bounded')

  if (request.method === 'GET') return health_probe(request, time)
  if (request.method !== 'POST') return json_error(405, 'method_not_allowed', 'Use POST.')

  const body = await body_read(request, body_bytes_max)
  if (!body.ok) return body.response

  const port = worker_port()
  if (port === 0) return json_error(503, 'board_route_away', 'The board router is disabled.')

  const payload = body.value as RoutePayload
  if (Array.isArray(payload.history) && payload.history.length > 0) {
    const escalated = await fast_llm_route(payload, time)
    if (escalated) return json_no_store(escalated)
    return json_error(503, 'board_route_away', 'The fast router could not answer.')
  }

  const { signal, cancel } = body_timeout(request, worker_timeout_ms, time)
  let jev: Record<string, unknown> | null = null
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/route`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'content-type': 'application/json' },
      signal,
    })
    current_run?.step()
    current_run?.rest()
    jev = (await answer.json()) as Record<string, unknown>
  } catch {
    worker_start(time)
  } finally {
    cancel?.()
  }

  if (jev && jev.action === 'route') return json_no_store(jev)
  const revoked = body_revoked(request)
  if (revoked) return revoked

  const escalated = await fast_llm_route(payload, time)
  if (escalated) return json_no_store(escalated)
  if (jev) return json_no_store(jev)
  return json_error(503, 'board_route_away', 'The board router is starting, or cannot run here.')
}
