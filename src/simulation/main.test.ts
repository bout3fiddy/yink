import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'

function children_of(parent_pid: number): number[] {
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
    const found: number[] = []
    for (const line of out.split('\n')) {
      const parts = line.trim().split(/\s+/)
      const pid = Number(parts[0])
      const ppid = Number(parts[1])
      if (Number.isInteger(pid) && ppid === parent_pid) found.push(pid)
    }
    return found
  } catch {
    return []
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function wait_until<T>(read: () => T, ready: (value: T) => boolean, ms: number): Promise<T> {
  const deadline = Date.now() + ms
  let current = read()
  while (!ready(current) && Date.now() < deadline) {
    await Bun.sleep(25)
    current = read()
  }
  return current
}

test('stopping a parallel simulation terminates its shard processes', async () => {
  const parent = Bun.spawn([process.execPath, 'src/simulation/main.ts', '0', '2'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', SIM_JOBS: '2', STEPS: '100000' },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  let children: number[] = []
  let parent_done = false
  try {
    children = await wait_until(() => children_of(parent.pid), (list) => list.length >= 2, 10_000)
    expect(children).toHaveLength(2)
    parent.kill('SIGTERM')
    await parent.exited
    parent_done = true
    const left = await wait_until(
      () => children.filter(alive),
      (list) => list.length === 0,
      2_000,
    )
    expect(left).toEqual([])
  } finally {
    for (const pid of children) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Already terminated.
      }
    }
    if (!parent_done) {
      try {
        parent.kill('SIGKILL')
      } catch {
        // Already terminated.
      }
      await parent.exited
    }
  }
}, 20_000)
