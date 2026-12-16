// Stopping the board's process is bounded whatever state the process is in: already gone by a
// signal, leaving on SIGTERM, or ignoring SIGTERM until killed. Starting it outlives a port
// taken by something else.

import { expect, test } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import {
  board_port, child_exited, child_start, child_stop, contexts_close, daemon_started, daemons_left,
  worker_daemons,
} from './board_child'

test('parallel browsers never pick the same listener or an outgoing connection number', () => {
  const ports = new Set<number>()
  for (let worker = 0; worker < 2; worker++) {
    for (let n = 0; n < 1000; n++) ports.add(board_port(worker, (n + 0.5) / 1000))
  }
  expect(ports.size).toBe(2000)
  expect(Math.min(...ports)).toBeGreaterThan(1024)
  expect(Math.max(...ports)).toBeLessThan(32768)
})

function idle_child(ignore_term: boolean): ChildProcess {
  const handler = ignore_term ? "process.on('SIGTERM', () => {});" : ''
  const script = `${handler} process.stdout.write('ready'); setInterval(() => {}, 1000)`
  return spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
}

async function ready(child: ChildProcess): Promise<void> {
  await new Promise((resolve) => child.stdout?.once('data', resolve))
}

async function exit_wait(child: ChildProcess): Promise<void> {
  if (child_exited(child)) return

  await new Promise((resolve) => child.once('exit', resolve))
}

test('a live board fails its own journey and the next starts clean', async () => {
  const child = idle_child(false)
  try {
    await ready(child)
    daemon_started('board', child.pid!)
    expect(daemons_left()).toEqual([child.pid!])
    expect(daemons_left()).toEqual([])
    daemon_started('board', child.pid!)
  } finally {
    await child_stop(child)
  }
  expect(daemons_left()).toEqual([])
  expect(() => daemon_started('board', -1)).toThrow('Missing disposable board pid')
})

test('a shared host and a replacement are checked when the worker fixture ends', () => {
  const remaining = worker_daemons('shared')
  expect(() => worker_daemons('shared')).toThrow('Worker already owns this board')
  daemon_started('shared', process.pid)
  expect(daemons_left()).toEqual([])
  daemon_started('private', process.pid)
  expect(daemons_left()).toEqual([process.pid])
  daemon_started('shared', process.ppid)
  expect(remaining()).toEqual([process.pid, process.ppid])
  daemon_started('shared', process.pid)
  expect(daemons_left()).toEqual([process.pid])
})

// The regression: a child already ended by a signal has `exitCode` null and `signalCode` set.
// Checking `exitCode` alone waited for an `exit` event that had already been emitted.
test('a child already ended by a signal is not waited for', async () => {
  const child = idle_child(false)
  await ready(child)
  child.kill('SIGTERM')
  await exit_wait(child)
  expect(child.exitCode).toBeNull()
  expect(child.signalCode).toBe('SIGTERM')

  const stop = await child_stop(child, 200, 200)
  expect(stop).toEqual({ outcome: 'already_exited', elapsed_ms: 0 })
})

test('a running child leaves on SIGTERM', async () => {
  const child = idle_child(false)
  await ready(child)
  const stop = await child_stop(child, 2_000, 2_000)
  expect(stop.outcome).toBe('terminated')
  expect(stop.elapsed_ms).toBeLessThan(2_000)
  expect(child_exited(child)).toBe(true)
})

test('a child ignoring SIGTERM is killed after the bounded wait', async () => {
  const child = idle_child(true)
  await ready(child)
  const stop = await child_stop(child, 200, 2_000)
  expect(stop.outcome).toBe('killed')
  expect(stop.elapsed_ms).toBeGreaterThanOrEqual(200)
  expect(child.signalCode).toBe('SIGKILL')
})

// The regression: a port was found free, something took it before the board did, and the journey
// waited on a board that had already left.
test('a child that loses its port to something else is started on another', async () => {
  const ports: number[] = []
  const answers = (port: number) => `Bun.serve({ port: ${port}, fetch: () => new Response('') })`
  const { child, port } = await child_start((at) => {
    ports.push(at)
    const script = ports.length === 1 ? 'process.exit(1)' : answers(at)
    return spawn(process.execPath, ['-e', script], { stdio: 'ignore' })
  }, '/')

  try {
    expect(ports).toHaveLength(2)
    expect(port).toBe(ports[1]!)
    expect(child_exited(child)).toBe(false)
  } finally {
    await child_stop(child)
  }
})

test('a child that always leaves is an error, not a wait', async () => {
  const leaves = () => spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' })
  await expect(child_start(leaves, '/')).rejects.toThrow('left 3 times, the last with 3')
})

test('a failed context close still releases the remaining pages and the owned board', async () => {
  const child = idle_child(false)
  await ready(child)
  let closed = false
  const pages = [
    { close: async () => { throw new Error('trace gone') } },
    { close: async () => { closed = true } },
  ]
  try {
    await expect(contexts_close(pages, child)).rejects.toThrow('trace gone')
    expect(closed).toBe(true)
    expect(child_exited(child)).toBe(true)
  } finally {
    await child_stop(child)
  }
})
