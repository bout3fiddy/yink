// The board process each browser journey owns: started on a port of its own, and stopped, with
// the browser contexts it opened closed. All of it is bounded, and teardown is timed so a slow
// step is visible in the output.
//
// A child that has already exited, by its own code or by a signal, never emits `exit` again:
// Node sets `exitCode` for a normal exit and `signalCode` for a signalled one, and only one of
// them is ever set. Waiting for `exit` after either would wait forever.

import type { BrowserContext } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import net from 'node:net'
import { process_alive } from '../src/server/server_state'

// A CLI-started board is detached. Its process can outlive even the removal
// of the root. Check the actual pids at the end of their owning fixture,
// including any replacement started during a restart.
const journey = new Set<number>()
const workers = new Map<string, Set<number>>()

export function daemon_started(root: string, pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw Error('Missing disposable board pid')
  const started = workers.get(root) ?? journey
  started.add(pid)
}

export function worker_daemons(root: string) {
  if (workers.has(root)) throw Error('Worker already owns this board')
  const started = new Set<number>()
  workers.set(root, started)
  return () => {
    workers.delete(root)
    return daemons_left(started)
  }
}

export function daemons_left(started = journey) {
  const pids = [...started]
  started.clear()
  return pids.filter(process_alive)
}

// How long the board gets to leave after SIGTERM, then after SIGKILL.
export const child_term_wait_ms = 5_000
export const child_kill_wait_ms = 5_000

export type ChildStop = {
  outcome: 'already_exited' | 'terminated' | 'killed'
  elapsed_ms: number
}

export function child_exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

// Resolves true when the child exits within `wait_ms`, false otherwise. Never leaves a timer.
function child_exit_wait(child: ChildProcess, wait_ms: number): Promise<boolean> {
  if (child_exited(child)) return Promise.resolve(true)

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', on_exit)
      resolve(child_exited(child))
    }, wait_ms)
    const on_exit = () => {
      clearTimeout(timer)
      resolve(true)
    }
    child.once('exit', on_exit)
  })
}

const child_ready_wait_ms = 20_000
const ports_tried_max = 3

// Between probing a port and the disposable daemon binding it, an outbound
// browser connection can take that number. Keep below both runners' ephemeral
// ranges and give each parallel worker its own set even during simultaneous starts.
const port_lowest = 16000
const port_count = 16000
const lanes = 16
const port_tries_max = 64

export function board_port(index: number, random: number) {
  return port_lowest + lanes * Math.floor(random * (port_count / lanes)) + index % lanes
}

async function port_open(port: number): Promise<boolean> {
  const probe = net.createServer((caller) => caller.destroy())
  const opened = await new Promise<boolean>((resolve) => {
    probe.once('error', () => resolve(false))
    probe.listen(port, '0.0.0.0', () => resolve(true))
  })

  if (opened) await new Promise<void>((resolve) => probe.close(() => resolve()))

  return opened
}

export async function port_free(): Promise<number> {
  const index = Number(process.env.TEST_PARALLEL_INDEX ?? 0)
  for (let tries = 0; tries < port_tries_max; tries += 1) {
    const port = board_port(index, Math.random())

    if (await port_open(port)) return port
  }

  throw new Error('No free port for the disposable board')
}

// Waits until the child answers at `url`: false when it leaves instead. One that does neither
// in time is stopped, so that nothing is left behind a start that failed.
export async function child_ready(child: ChildProcess, url: string): Promise<boolean> {
  const deadline_ms = Date.now() + child_ready_wait_ms

  while (Date.now() < deadline_ms) {
    if (child_exited(child)) return false

    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1_000) })).ok) return true
    } catch {
      // Not listening yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  await child_stop(child)
  throw new Error(`the board process ${child.pid} did not answer at ${url}`)
}

// Starts a child on a port found free, and waits until it answers at `path`. Anything on the
// machine may take the port between the two, and the child then leaves: another is picked.
export async function child_start(start: (port: number) => ChildProcess, path: string) {
  let last: ChildProcess | null = null

  for (let tries = 0; tries < ports_tried_max; tries += 1) {
    const port = await port_free()
    const child = start(port)

    if (await child_ready(child, `http://127.0.0.1:${port}${path}`)) return { child, port }

    last = child
  }

  const left = last?.signalCode ?? last?.exitCode
  throw new Error(`the board process left ${ports_tried_max} times, the last with ${left}`)
}

// Stops an owned child: SIGTERM, then SIGKILL, each waited for a bounded time. Throws only if
// the child outlives SIGKILL, which would leave a process behind.
export async function child_stop(
  child: ChildProcess,
  term_wait_ms = child_term_wait_ms,
  kill_wait_ms = child_kill_wait_ms,
): Promise<ChildStop> {
  const started_ms = Date.now()

  if (child_exited(child)) return { outcome: 'already_exited', elapsed_ms: 0 }

  child.kill('SIGTERM')

  if (await child_exit_wait(child, term_wait_ms)) {
    return { outcome: 'terminated', elapsed_ms: Date.now() - started_ms }
  }

  child.kill('SIGKILL')

  if (await child_exit_wait(child, kill_wait_ms)) {
    return { outcome: 'killed', elapsed_ms: Date.now() - started_ms }
  }

  throw new Error(`the board process ${child.pid} outlived SIGKILL`)
}

// Closes every context, even when one fails, and reports how long each took.
export async function contexts_close(
  contexts: readonly Pick<BrowserContext, 'close'>[],
  child?: ChildProcess,
): Promise<number[]> {
  const elapsed_ms: number[] = []
  const errors: unknown[] = []

  for (const context of contexts) {
    const started_ms = Date.now()

    try {
      await context.close()
    } catch (error) {
      errors.push(error)
    }

    elapsed_ms.push(Date.now() - started_ms)
  }

  // A trace or browser error while closing must not leave the server
  // attached to the worker, preventing it from reporting the first error.
  if (child) await child_stop(child)
  if (errors.length > 0) throw errors[0]

  return elapsed_ms
}
