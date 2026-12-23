import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// Each actual host opens agents/<session>-<pid>.log before it joins. A
// process table alone is ambiguous. A child can still have its parent's
// command before exec, and a prompt can include the command as text.
export function hosts_started(root: string, session?: string): number[] {
  const directory = path.join(root, 'agents')
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory).flatMap((name) => {
    const match = /^([0-9a-f]{16})-(\d+)\.log$/.exec(name)
    if (!match || (session && match[1] !== session)) return []
    return [Number(match[2])]
  })
}

export function host_pids(root: string, session?: string, lines = processes()) {
  const result: number[] = []
  for (const line of lines) {
    const match = /^\s*(\d+)\s+\S+\s+.+?\sagent-host --session ([a-f0-9]{16}) --agent /.exec(line)
    if (!match || (session && match[2] !== session)) continue
    const pid = Number(match[1])
    if (pid > 1 && fs.existsSync(path.join(root, 'agents', match[2] + '-' + pid + '.log'))) {
      result.push(pid)
    }
  }
  return result
}

function processes() {
  return execFileSync('ps', ['-A', '-ww', '-o', 'pid=,args='], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }).split('\n')
}

// The host leaves its board on SIGINT, closes its listener and stops its helpers. On SIGTERM it
// would keep its place, and the board would start it again.
// Only signal a live host with its own log inside this disposable board.
export function hosts_stop(root: string) {
  for (const pid of host_pids(root)) {
    try {
      process.kill(pid, 'SIGINT')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
}
