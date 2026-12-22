// One local simulation run at a time on a shared computer. Multiple agents pushing
// together wait their turn instead of competing for every CPU core with live work.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const queue_root = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir()
export const default_sim_queue = path.join(queue_root, 'yink-sim-queue')
const poll_ms = 250
const say_every_ms = 15_000
const wait_ms_max = 15 * 60_000

type Owner = { pid: number; cwd: string }

function owner_read(queue_path: string): Owner | null {
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(queue_path, 'owner'), 'utf8')) as Owner
    return Number.isInteger(owner.pid) && owner.pid > 0 ? owner : null
  } catch {
    return null
  }
}

function process_lives(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function queue_take(queue_path: string): boolean {
  try {
    fs.mkdirSync(queue_path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return false
  }
  const owner = JSON.stringify({ pid: process.pid, cwd: process.cwd() })
  fs.writeFileSync(path.join(queue_path, 'owner'), owner)
  return true
}

function queue_free_if_left(queue_path: string): void {
  const owner = owner_read(queue_path)
  if (owner !== null) {
    if (!process_lives(owner.pid)) fs.rmSync(queue_path, { recursive: true, force: true })
    return
  }
  try {
    const age_ms = Date.now() - fs.statSync(queue_path).mtimeMs
    if (age_ms > 10_000) fs.rmSync(queue_path, { recursive: true, force: true })
  } catch {
    // Gone already: the next take decides.
  }
}

function queue_leave(queue_path: string): void {
  if (owner_read(queue_path)?.pid === process.pid) {
    fs.rmSync(queue_path, { recursive: true, force: true })
  }
}

export function nice_command(cmd: string[]): string[] {
  return process.platform === 'win32' ? cmd : ['nice', '-n', '10', ...cmd]
}

export async function with_sim_queue<T>(
  work: () => Promise<T>,
  queue_path = default_sim_queue,
): Promise<T> {
  if (process.env.CI) return work()
  const waiting_since_ms = Date.now()
  let said_ms = 0
  while (!queue_take(queue_path)) {
    queue_free_if_left(queue_path)
    if (Date.now() - waiting_since_ms > wait_ms_max) {
      const mins = wait_ms_max / 60_000
      throw new Error(`Another local simulation held this computer for ${mins} min.`)
    }
    if (Date.now() - said_ms >= say_every_ms) {
      said_ms = Date.now()
      const owner = owner_read(queue_path)
      const whose = owner === null ? '' : ` (pid ${owner.pid}, in ${owner.cwd})`
      console.log(`Waiting for another local simulation${whose}: one at a time on this computer.`)
    }
    await new Promise((resolve) => setTimeout(resolve, poll_ms))
  }
  const release = () => queue_leave(queue_path)
  process.once('exit', release)
  try {
    return await work()
  } finally {
    process.off('exit', release)
    release()
  }
}
