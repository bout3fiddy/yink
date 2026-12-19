// Detect live background jobs started by an agent's engine process (dev servers, builds, gates,
// watchers) without false-positiving on startup MCP servers or git's internal fsmonitor daemon.

import { assert } from '../shared/assert'
import { age_ms } from './codex_bridge'

// Children started within this window of engine launch are treated as engine boot helpers (MCP).
export const engine_boot_grace_ms = 30_000

const internal_helper_pattern = new RegExp(
  [
    '\\bfsmonitor--daemon\\b',
    '\\bmcp(?:-server)?\\b',
    '\\bcodex-code-mode-host\\b',
    '/cua_node/bin/node_repl\\b',
  ].join('|'),
  'iu',
)

type Proc = {
  readonly pid: number
  readonly ppid: number
  readonly etime: string
  readonly args: string
}

function ps_parse(listed: string): readonly Proc[] {
  const procs: Proc[] = []

  for (const row of listed.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(row)

    if (match === null) continue

    procs.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      etime: match[3]!,
      args: match[4]!,
    })
  }

  return procs
}

export type LiveChildJob = {
  readonly pid: number
  readonly elapsed_ms: number
  readonly args: string
}

// Descendant jobs of `root_pid` that look like live work started after engine boot.
export function live_child_job_details(
  listed: string,
  root_pid: number,
  started_ms: number,
  now_ms: number,
  grace_ms = engine_boot_grace_ms,
): LiveChildJob[] {
  assert(Number.isInteger(root_pid) && root_pid > 0, 'root pid is a positive integer')
  assert(started_ms <= now_ms && grace_ms >= 0, 'engine started in the past')

  const procs = ps_parse(listed)
  const by_parent = new Map<number, Proc[]>()

  for (const proc of procs) {
    const group = by_parent.get(proc.ppid)
    if (group === undefined) by_parent.set(proc.ppid, [proc])
    else group.push(proc)
  }

  const jobs: LiveChildJob[] = []
  const visited = new Set<number>([root_pid])
  const stack: Proc[] = [...(by_parent.get(root_pid) ?? [])]

  while (stack.length > 0) {
    const proc = stack.pop()!

    if (visited.has(proc.pid)) continue

    visited.add(proc.pid)

    if (internal_helper_pattern.test(proc.args)) continue

    // ps reports etime to the nearest second; with grace_ms === 0 every non-internal child counts.
    const elapsed_ms = age_ms(proc.etime)
    const born_ms = now_ms - elapsed_ms

    if (grace_ms === 0 || born_ms + 1000 >= started_ms + grace_ms) {
      jobs.push({ pid: proc.pid, elapsed_ms, args: proc.args })
    }

    for (const child of by_parent.get(proc.pid) ?? []) stack.push(child)
  }

  return jobs
}

// Descendant PIDs of `root_pid` that look like live work started after engine boot.
export function live_child_jobs(
  listed: string,
  root_pid: number,
  started_ms: number,
  now_ms: number,
  grace_ms = engine_boot_grace_ms,
): number[] {
  return live_child_job_details(listed, root_pid, started_ms, now_ms, grace_ms).map(
    (job) => job.pid,
  )
}

const shell_wrapper_pattern = /^(?:\/(?:usr\/)?bin\/)?(?:sh|zsh|bash|dash)(?:\s|$)/u

// Plain words for what a live child command is doing, shown when an agent is quiet waiting on it.
export function child_job_label(args: string): string {
  const line = args.trim()
  if (/\bgate(?:\.ts)?\b/u.test(line)) return 'Waiting on gate'
  if (/\bgh\s+(?:run\s+watch|pr\s+checks)\b/u.test(line)) return 'Waiting on CI'
  if (/\b(?:playwright|vitest|jest)\b|\bbun\s+test\b/u.test(line)) return 'Running tests'
  if (/\b(?:vite\s+build|tsc)\b|\bbun\s+run\s+build\b/u.test(line)) return 'Building'
  if (/\bsleep\s+\d/u.test(line)) return 'Waiting'

  const first = line.split(/\s+/u)[0] ?? ''
  const base = first.split('/').at(-1)?.replace(/[^a-zA-Z0-9._-]/gu, '') ?? ''
  return base === '' ? 'Running a command' : `Running ${base}`
}

// A single progress line for the longest-running live child job (preferring a real command over
// its outer shell wrapper), or null when nothing is running.
export function child_job_heartbeat(jobs: readonly LiveChildJob[]): string | null {
  if (jobs.length === 0) return null

  const specific = jobs.filter((job) => !shell_wrapper_pattern.test(job.args.trim()))
  const pool = specific.length > 0 ? specific : jobs
  const picked = pool.reduce((best, one) => (one.elapsed_ms > best.elapsed_ms ? one : best))
  const label = child_job_label(picked.args)
  const mins = Math.max(1, Math.round(picked.elapsed_ms / 60_000))
  return `${label}, ${mins} min`
}
