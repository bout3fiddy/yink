// What the gate and the release ask of git and of GitHub: run a command, find the gate's run
// for a commit or a branch, wait for it, and read what its failed jobs printed.

import { spawnSync } from 'node:child_process'
import { new_failures, progress, type GateJob, type GateRun } from './gate_report'

const workflow = 'gate.yml'
const run_fields = 'databaseId,status,conclusion,url,headSha,headBranch,jobs,' +
  'createdAt,updatedAt,attempt'
const run_appears_ms_max = 90_000
const run_ends_ms_max = 60 * 60_000
const poll_ms = 10_000

export function command(name: string, args: string[]): { ok: boolean; out: string } {
  const done = spawnSync(name, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const ok = done.status === 0
  return { ok, out: `${done.stdout ?? ''}${ok ? '' : (done.stderr ?? '')}` }
}

export function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

export function git(args: string[]): string {
  const done = command('git', args)
  if (!done.ok) stop(`git ${args.join(' ')} failed:\n${done.out}`)
  return done.out.trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function run_view(run_id: number): GateRun {
  const done = command('gh', ['run', 'view', String(run_id), '--json', run_fields])
  if (!done.ok) stop(`gh could not read run ${run_id}:\n${done.out}`)
  return JSON.parse(done.out) as GateRun
}

// The newest run of the gate for a commit or for a branch, or null when there is none yet.
export function run_find(filter: string[]): GateRun | null {
  const args = ['run', 'list', '--workflow', workflow, '--limit', '1', '--json', 'databaseId']
  const done = command('gh', args.concat(filter))
  if (!done.ok) stop(`gh could not list runs:\n${done.out}`)
  const runs = JSON.parse(done.out) as { databaseId: number }[]
  const newest = runs[0]
  return newest === undefined ? null : run_view(newest.databaseId)
}

export function failed_logs_print(run: GateRun, printed = new Map<number, boolean>()) {
  const lines = new_failures(run, printed, (id) => {
    const done = command('gh', ['api', `repos/{owner}/{repo}/actions/jobs/${id}/logs`])
    return done.ok ? done.out : null
  })
  for (const line of lines) console.log(line)
}

// A fast-forward to main can have the same commit as a narrower branch run.
export function push_filter(sha: string, branch: string) {
  return ['--commit', sha, '--branch', branch, '--event', 'push']
}

type Update = { jobs: GateJob[]; tag: string | undefined }

// A run view takes three requests. For progress alone read its jobs in one.
// On completion, missing data or a changed response format ask for the whole
// run again. A jobs response can never authorize a pass or a release.
export function running_jobs(run: GateRun, last: Update | null, ask = command): Update | null {
  const url = 'repos/{owner}/{repo}/actions/runs/' + run.databaseId + '/jobs?per_page=100'
  const args = ['api', '--include', url]
  if (last?.tag) args.push('--header', 'If-None-Match: ' + last.tag)
  const { ok, out } = ask('gh', args)
  // gh exits nonzero for 304. Only reuse the response we sent a tag for.
  if (last?.tag && /^HTTP\/[\d.]+ 304\b/.test(out)) return last
  const end = out.search(/\r?\n\r?\n/)
  if (!ok || end < 0) return null
  const tag = /^etag: ((?:W\/)?"[a-zA-Z0-9._-]+")\r?$/im.exec(out.slice(0, end))?.[1]
  try {
    const { jobs, total_count } = JSON.parse(out.slice(end))
    if (!Array.isArray(jobs) || jobs.length !== total_count) return null
    const result: GateJob[] = []
    for (const job of jobs) {
      if (job.run_id !== run.databaseId || job.head_sha !== run.headSha) return null
      if (!Number.isSafeInteger(job.id) || typeof job.name !== 'string') return null
      if (typeof job.status !== 'string' || !Array.isArray(job.steps)) return null
      for (const step of job.steps) if (typeof step.name !== 'string') return null
      result.push({
        databaseId: job.id, name: job.name, status: job.status,
        conclusion: job.conclusion, steps: job.steps,
      })
    }
    if (!result.some((job) => ['in_progress', 'queued'].includes(job.status))) return null
    return { jobs: result, tag }
  } catch {
    return null
  }
}

export async function run_await(sha: string, branch: string): Promise<GateRun> {
  const started_ms = Date.now()
  const filter = push_filter(sha, branch)
  let run = run_find(filter)
  while (run === null) {
    if (Date.now() - started_ms > run_appears_ms_max) {
      stop(`No gate run appeared for ${branch} at ${sha}.`)
    }
    await sleep(Date.now() - started_ms < 5_000 ? 5_000 : 20_000)
    run = run_find(filter)
  }
  if (run.headSha !== sha || run.headBranch !== branch) stop('Gate returned the wrong push.')
  console.log(`Gate run: ${run.url}`)
  const seen = new Set<string>()
  const printed = new Map<number, boolean>()
  let update: Update | null = null
  while (run.status !== 'completed') {
    const elapsed = Math.round((Date.now() - started_ms) / 1000)
    const current = update ? { ...run, jobs: update.jobs } : run
    for (const line of progress(current, seen)) console.log(`  +${elapsed}s  ${line}`)
    failed_logs_print(current, printed)
    if (Date.now() - started_ms > run_ends_ms_max) return run
    await sleep(poll_ms)
    update = running_jobs(run, update)
    if (!update) run = run_view(run.databaseId)
  }
  failed_logs_print(run, printed)
  return run
}
