// What a gate run came to, in words and as an exit code: 0 every job passed, 1 one failed or
// was stopped, 2 not finished. Kept apart from the asking so that it is tested without GitHub.

export type GateJob = {
  databaseId: number
  name: string
  status: string
  conclusion: string | null
  startedAt?: string
  completedAt?: string
  steps?: { name: string; status: string; conclusion: string | null }[]
}

export type GateRun = {
  databaseId: number
  status: string
  conclusion: string | null
  url: string
  headSha: string
  headBranch: string
  jobs: GateJob[]
  createdAt?: string
  updatedAt?: string
  attempt?: number
}

export type GateReport = { exit_code: 0 | 1 | 2; text: string }

// GitHub can call a workflow successful even when a condition omitted a job.
// Check the names, so a duplicate shard cannot stand in for the one missing.
const unit_jobs = ['scope', 'unit, ubuntu-24.04']
const checks = [
  ...unit_jobs,
  ...['stage', 'screens', 'windows'].map((suite) => `board speed, ${suite}, Linux Chromium`),
]
const chromium = (count: number) => Array.from(
  { length: count }, (_, n) => 'browser ' + (n + 1) + ' of ' + count + ', Linux Chromium',
)
const services = ['Rust peer', 'handshake server']
// As many as the matrix in gate.yml has.
export const simulation_shares = 4
const simulation = [
  'simulation tests', 'simulation result',
  ...Array.from({ length: simulation_shares }, (_, n) =>
    `simulation ${n + 1} of ${simulation_shares}`),
]
const web_jobs = [...checks, ...chromium(12), ...simulation]
const linux_jobs = [...web_jobs, ...services]
export const mac_jobs = [1, 2, 3, 4, 5].map((n) => 'browser ' + n + ' of 5, Mac WebKit')
export const main_mac_jobs = ['scope', ...mac_jobs]
export const main_jobs = [
  ...checks, ...chromium(10), ...simulation, ...services, ...mac_jobs,
]

export type Result = Pick<GateJob, 'name' | 'status' | 'conclusion' | 'steps'>

function passed(job: Result) {
  return job.status === 'completed' && job.conclusion === 'success' && !first_failure(job)
}

function missing_jobs(jobs: Result[], required: string[]) {
  const names = new Set(jobs.filter(passed).map((job) => job.name))
  return required.filter((name) => !names.has(name))
}

export function missing_main(jobs: Result[]) {
  return missing_jobs(jobs, main_jobs)
}

export function missing_mac(jobs: Result[]) {
  return missing_jobs(jobs, main_mac_jobs)
}

function scope_steps(jobs: Result[]) {
  return (jobs.find((job) => job.name === 'scope')?.steps ?? [])
    .filter((step) => step.status === 'completed' && step.conclusion === 'success')
}

export function scope_base(jobs: Result[]): string | null {
  const bases = scope_steps(jobs).filter((step) => step.name.startsWith('Linux base '))
  if (bases.length !== 1) return null
  const match = /^Linux base ([a-f0-9]{40})$/.exec(bases[0]!.name)
  return match ? match[1]! : null
}

export function main_mac_branch_run(jobs: Result[]): string | null {
  const plans = scope_steps(jobs).filter((step) => step.name.startsWith('Main plan '))
  if (plans.length !== 1) return null
  const match = /^Main plan mac-only (\d+)$/.exec(plans[0]!.name)
  return match ? match[1]! : null
}

export function branch_plan_name(jobs: Result[]): 'unit' | 'focused' | 'web' | 'full' | null {
  const plans = scope_steps(jobs).filter((step) => step.name.startsWith('Linux plan '))
  if (plans.length !== 1) return null
  const name = plans[0]!.name
  if (name === 'Linux plan unit []') return 'unit'
  if (name === 'Linux plan web []') return 'web'
  if (name === 'Linux plan full []') return 'full'
  if (/^Linux plan focused \[("[a-z0-9_]+"(?:,"[a-z0-9_]+")*)\]$/.test(name)) return 'focused'
  return null
}

// The scope job names its plan before the other machines start. Read it
// from this run. A local checkout might have moved or be on another branch.
function required_jobs(run: GateRun) {
  if (run.headBranch === 'main') {
    return main_mac_branch_run(run.jobs) !== null ? main_mac_jobs : main_jobs
  }
  const plans = scope_steps(run.jobs).filter((step) => step.name.startsWith('Linux plan '))
  if (plans.length !== 1) return linux_jobs
  const name = plans[0]!.name
  if (name === 'Linux plan unit []') return unit_jobs
  if (name === 'Linux plan web []') return web_jobs
  const focused = /^Linux plan focused \[("[a-z0-9_]+"(?:,"[a-z0-9_]+")*)\]$/.exec(name)
  if (!focused) return linux_jobs
  const files = focused[1]!.split(',').map((file) => file.slice(1, -1))
  return [...unit_jobs, ...files.map((file) => file + ' journey, Linux Chromium')]
}

// gh already returns steps on each poll. A milestone can help someone correct a bad
// change while the other jobs run. Only gate_report makes the final decision.
const milestones = new Set([
  'Check transitions and services', 'Check controls', 'Typecheck and build',
  'Mac OS unit tests', 'Simulation unit tests', 'Simulate a share of the runs',
  'Decide from all runs', 'Compare board speed',
])

// The step following an early failure names the first unexpected test. It
// can still be running. Do not copy arbitrary process output to the terminal.
function first_failure(job: Result) {
  for (const step of job.steps ?? []) {
    if (step.status !== 'in_progress' && step.status !== 'completed') continue
    if (step.conclusion === 'skipped') continue
    const match = /^Finish after (tests\/[\w./-]+\.e2e\.ts:\d+|browser)$/i.exec(step.name)
    if (match) return match[1]
  }
}

export function progress(run: GateRun, seen: Set<string>) {
  const lines: string[] = []
  for (const job of run.jobs) {
    const url = run.url + '/job/' + job.databaseId
    const failed = job.databaseId + '/failed'
    const first = first_failure(job)
    if (first && !seen.has(failed + '/first')) {
      seen.add(failed + '/first')
      seen.add(failed)
      lines.push(`failure  ${job.name} / ${first}  ${url}`)
    }
    for (const step of job.steps ?? []) {
      if (step.status !== 'completed') continue
      if (first && (step.name === 'Run independent journeys' ||
        step.name === 'Finish after ' + first)) continue
      if (step.conclusion !== 'failure' &&
        !(step.conclusion === 'success' && milestones.has(step.name))) continue
      const key = job.databaseId + '/' + step.name
      if (seen.has(key)) continue
      seen.add(key)
      const link = step.conclusion === 'failure' ? '  ' + url : ''
      if (link) seen.add(failed)
      lines.push(`${step.conclusion}  ${job.name} / ${step.name}${link}`)
    }
    if (job.status === 'completed' && job.conclusion !== 'success' &&
      job.conclusion !== 'skipped' && !seen.has(failed)) {
      seen.add(failed)
      lines.push(`${job.conclusion}  ${job.name}  ${url}`)
    }
  }
  // Jobs appear in stages. Report only completed work, never a speculative total.
  const count = run.jobs.filter(passed).length
  const key = 'passed/' + count
  if (count && run.status !== 'completed' && !seen.has(key)) {
    seen.add(key)
    lines.push(count + (count === 1 ? ' job passed' : ' jobs passed'))
  }
  return lines
}

function job_seconds(job: GateJob): number | null {
  if (!job.startedAt || !job.completedAt) return null
  const seconds = (Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds) : null
}

// Wall time includes the queue. Sum runner time separately to expose the cost
// of parallelism. GitHub keeps the original creation time on a rerun.
function timing(run: GateRun, jobs: GateJob[]): string[] {
  if (run.attempt !== 1 || !run.createdAt || !run.updatedAt || !jobs.length) return []
  const created = Date.parse(run.createdAt)
  const updated = Date.parse(run.updatedAt)
  let first = Infinity
  let last = -Infinity
  let total = 0
  for (const job of jobs) {
    const seconds = job_seconds(job)
    if (seconds === null) return []
    first = Math.min(first, Date.parse(job.startedAt!))
    last = Math.max(last, Date.parse(job.completedAt!))
    total += seconds
  }
  if (!(created <= first && last <= updated)) return []
  const elapsed = Math.round((updated - created) / 1000)
  const span = Math.round((last - first) / 1000)
  return [`  ${elapsed}s elapsed, ${span}s from first job to last, ` +
    `${total} runner seconds across ${jobs.length} jobs`]
}

function job_line(job: GateJob): string {
  const seconds = job_seconds(job)
  const took = seconds === null ? '' : `  ${Math.floor(seconds / 60)}m${seconds % 60}s`
  const word = job.status !== 'completed' ? 'running' : (job.conclusion ?? 'unknown')
  const first = first_failure(job)
  return `  ${word.padEnd(9)} ${job.name}${took}` + (first ? '  failed ' + first : '')
}

export function gate_report(run: GateRun): GateReport {
  const head = `${run.headBranch} at ${run.headSha.slice(0, 7)}`
  const lines = [...run.jobs].sort((a, b) => a.name.localeCompare(b.name)).map(job_line)
  if (run.status !== 'completed') {
    const text = `Gate still running for ${head}: ${run.url}\n${lines.join('\n')}`
    return { exit_code: 2, text }
  }
  // A branch can intentionally omit jobs. Main must provide the full set.
  const asked = run.jobs.filter((job) => job.conclusion !== 'skipped')
  lines.unshift(...timing(run, asked))
  const jobs_passed = asked.every(passed)
  if (run.conclusion === 'success' && jobs_passed && asked.length > 0) {
    const missing = missing_jobs(asked, required_jobs(run))
    if (missing.length) {
      const text = `Incomplete gate at ${head}: ${run.url}\nMissing: ${missing.join(' / ')}`
      return { exit_code: 1, text }
    }
    return { exit_code: 0, text: `Gate passed for ${head}: ${run.url}\n${lines.join('\n')}` }
  }
  const failed_count = asked.filter((job) => !passed(job)).length
  const text = `Gate FAILED for ${head}, ${failed_count} of ${asked.length} jobs: ${run.url}`
  return { exit_code: 1, text: `${text}\n${lines.join('\n')}` }
}

const failures_shown_max = 6
const failure_lines_max = 30
const log_end_lines_max = 15

// Read each red job as soon as it finishes. Logs can arrive after the job
// result. In that case try once more at the end, never on every poll.
export function new_failures(
  run: GateRun, printed: Map<number, boolean>, read: (id: number) => string | null,
) {
  const output: string[] = []
  const final = run.status === 'completed'
  for (const job of run.jobs) {
    if (job.status !== 'completed' || job.conclusion !== 'failure') continue
    const id = job.databaseId
    if (printed.get(id) || (!final && printed.has(id))) continue
    const log = read(id)
    printed.set(id, Boolean(log) || final)
    if (!log && !final) continue
    output.push('\n--- ' + job.name + ': what failed ---')
    if (log) {
      const lines = log.split('\n').filter((line) => !line.includes('[command]'))
        .map((line) => line.replace(/^\S+Z /, ''))
      const failed_at = lines.map((line) => line.includes('##[error]')).lastIndexOf(true)
      output.push(...failure_lines(lines.slice(0, failed_at + 1 || lines.length)))
    }
    output.push('All of it: gh run view --job ' + id + ' --log')
  }
  return output
}

// Bun prints an assertion before its "(fail)" line but a timeout immediately
// after it. Playwright puts the error after a numbered heading. Keep the end
// of the log too, for jobs that failed some other way.
export function failure_lines(lines: string[]): string[] {
  const shown: string[] = []
  let failures_count = 0
  let through = 0
  for (let index = 0; index < lines.length && failures_count < failures_shown_max; index += 1) {
    const line = lines[index] ?? ''
    const unit = line.startsWith('(fail)')
    const journey = /^\s+\d+\) \[/.test(line)
    if (!unit && !journey) continue
    const next = lines[index + 1] ?? ''
    if (unit && /^\s*\^ this test timed out after /.test(next)) {
      through = Math.max(through, index + 2)
      // Bun repeats the same failure and duration at the end of its group.
      if (!shown.includes(line)) {
        shown.push(line, next, '')
        failures_count += 1
      }
      continue
    }
    failures_count += 1
    const from = unit ? Math.max(0, index - failure_lines_max) : index
    const to = unit ? index + 1 : Math.min(lines.length, index + failure_lines_max)
    if (to > through) shown.push(...lines.slice(Math.max(from, through), to), '')
    through = Math.max(through, to)
  }
  return shown.concat(lines.slice(Math.max(through, lines.length - log_end_lines_max)))
}
