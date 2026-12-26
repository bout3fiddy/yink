import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { push_filter, running_jobs } from './gate_github'
import {
  failure_lines, gate_report, mac_jobs, main_jobs, new_failures, progress, type GateJob,
  type GateRun,
} from './gate_report'

test('a branch run at the same commit never qualifies a tag for release', () => {
  const sha = 'a'.repeat(40)
  const main = push_filter(sha, 'main')
  expect(main).toEqual(['--commit', sha, '--branch', 'main', '--event', 'push'])
  expect(push_filter(sha, 'work')).toEqual(['--commit', sha, '--branch', 'work', '--event', 'push'])
  const release = readFileSync('.github/workflows/release.yml', 'utf8')
  expect(release).toContain('gh run list --workflow gate.yml ' +
    push_filter('"$GITHUB_SHA"', 'main').join(' '))
  expect(release).toContain("--limit 1 --json databaseId --jq '.[0].databaseId'")
  const fields = 'headSha,headBranch,event,status,conclusion,jobs'
  expect(release).toContain('gh run view "$run" --json ' + fields)
  expect(release).toContain('env -u GH_TOKEN bun src/dev/gate_changes.ts "$GITHUB_SHA"')
  expect(readFileSync('src/dev/release.ts', 'utf8')).toContain("run_await(sha, 'main')")
})

function job(name: string, conclusion: string | null, status = 'completed'): GateJob {
  const startedAt = '2026-12-10T18:00:00Z'
  const completedAt = status === 'completed' ? '2026-12-10T18:02:05Z' : undefined
  return { databaseId: 1, name, status, conclusion, startedAt, completedAt }
}

function run(status: string, conclusion: string | null, jobs: GateJob[]): GateRun {
  const headSha = '0123456789abcdef'
  return { databaseId: 7, status, conclusion, url: 'https://x/7', headSha, headBranch: 'b', jobs }
}

function planned(plan: string) {
  const step = { name: 'Linux plan ' + plan, status: 'completed', conclusion: 'success' }
  return [{ ...job('scope', 'success'), steps: [step] }, job('unit, ubuntu-24.04', 'success')]
}

test('one conditional request reads progress, only the whole run can finish', () => {
  const active = run('in_progress', null, [])
  const step = { name: 'Check controls', status: 'completed', conclusion: 'failure' }
  const raw = {
    run_id: active.databaseId, head_sha: active.headSha, status: 'in_progress',
    id: 32, name: 'browser', conclusion: null, steps: [step],
  }
  const ask = (jobs: unknown[], total_count = jobs.length) => () => ({
    ok: true, out: 'HTTP/2.0 200 OK\neTag: W/"abc"\r\n\r\n' + JSON.stringify({ jobs, total_count }),
  })
  const first = running_jobs(active, null, ask([raw]))!
  expect(first.tag).toBe('W/"abc"')
  const current = { ...active, jobs: first.jobs }
  expect(progress(current, new Set())).toEqual([
    'failure  browser / Check controls  https://x/7/job/32',
  ])
  expect(gate_report(current).exit_code).toBe(2)
  const same = { ok: false, out: 'HTTP/2.0 304 Not Modified\r\n\r\ngh: HTTP 304' }
  expect(running_jobs(active, first, (name, args) => {
    expect(name).toBe('gh')
    expect(args).toContain('repos/{owner}/{repo}/actions/runs/7/jobs?per_page=100')
    expect(args).toContain('If-None-Match: W/"abc"')
    return same
  })).toBe(first)
  expect(running_jobs(active, null, () => same)).toBeNull()
  for (const conclusion of ['success', 'failure', 'cancelled']) {
    const done = { ...raw, status: 'completed', conclusion }
    expect(running_jobs(active, first, ask([done]))).toBeNull()
  }
  for (const bad of [{ head_sha: 'other' }, { run_id: 8 }, { id: null }, { steps: [null] }]) {
    expect(running_jobs(active, first, ask([{ ...raw, ...bad }]))).toBeNull()
  }
  expect(running_jobs(active, first, ask([raw], 2))).toBeNull()
  expect(running_jobs(active, first, () => ({ ok: false, out: 'gh: failed' }))).toBeNull()
  expect(running_jobs(active, first, () => ({ ok: true, out: 'ok\n\n{' }))).toBeNull()
})

test('print a finished failure during the run, checking back only for a late log', () => {
  const first = job('unit', 'failure')
  const late = { ...job('second', 'failure'), databaseId: 2 }
  const other = { ...job('other', null, 'in_progress'), databaseId: 3 }
  const active = run('in_progress', null, [first, late, other, job('last', 'skipped')])
  const seen = new Map<number, boolean>()
  const reads: number[] = []
  const read = (id: number) => {
    reads.push(id)
    if (id === 2 && active.status !== 'completed') return null
    return '2026-01-01T00:00:00Z bad answer ' + id + '\n##[error]process exited\ncleanup'
  }
  const now = new_failures(active, seen, read)
  expect(reads).toEqual([1, 2])
  expect(now).toContain('bad answer 1')
  expect(now).not.toContain('cleanup')
  expect(now).not.toContain('bad answer 2')
  expect(new_failures(active, seen, read)).toEqual([])
  expect(reads).toEqual([1, 2])
  active.status = 'completed'
  active.conclusion = 'failure'
  other.status = 'completed'
  other.conclusion = 'failure'
  const last = new_failures(active, seen, read)
  expect(reads).toEqual([1, 2, 2, 3])
  expect(last).not.toContain('bad answer 1')
  expect(last).toContain('bad answer 2')
  expect(last).toContain('bad answer 3')
  expect(new_failures(active, seen, read)).toEqual([])
  expect(gate_report(active).exit_code).toBe(1)
  expect(new_failures(active, new Map(), () => null).join(' ')).toContain('--job 1 --log')
})

test('a run passes only when it and every job of it passed', () => {
  const passed = gate_report(run('completed', 'success', planned('unit []')))
  expect(passed.exit_code).toBe(0)
  expect(passed.text).toContain('Gate passed for b at 0123456')
  expect(passed.text).toContain('success   unit, ubuntu-24.04  2m5s')

  const mixed = [job('unit', 'success'), job('browser', 'failure')]
  expect(gate_report(run('completed', 'failure', mixed)).exit_code).toBe(1)
  expect(gate_report(run('completed', 'failure', mixed)).text).toContain('1 of 2 jobs')
  // GitHub's word alone is not taken: a job that did not pass fails the gate.
  expect(gate_report(run('completed', 'success', mixed)).exit_code).toBe(1)
  expect(gate_report(run('completed', 'success', [])).exit_code).toBe(1)
})

test('the wait counts finished jobs only, including when a second wave appears', () => {
  const seen = new Set<string>()
  const jobs = [job('scope', 'success'), job('Mac', 'skipped'), job('unit', null, 'in_progress')]
  // The initial run can still say queued while later polls have fresh jobs.
  const active = run('queued', null, jobs)
  expect(progress(active, seen)).toEqual(['1 job passed'])
  jobs.push(job('browser', null, 'queued'))
  expect(progress(active, seen)).toEqual([])
  jobs[2] = job('unit', 'success')
  expect(progress(active, seen)).toEqual(['2 jobs passed'])
  expect(gate_report(active).exit_code).toBe(2)
})

test('elapsed time includes the queue, overlapping jobs cost two runners', () => {
  const jobs = [...planned('unit []'), job('Mac', 'skipped')]
  const result = {
    ...run('completed', 'success', jobs), attempt: 1,
    createdAt: '2026-12-10T17:59:50Z', updatedAt: '2026-12-10T18:02:06Z',
  }
  jobs[1]!.startedAt = '2026-12-10T18:00:15Z'
  jobs[1]!.completedAt = '2026-12-10T18:01:15Z'
  jobs[2]!.startedAt = '2026-11-11T00:00:00Z'
  expect(gate_report(result).text).toContain(
    '136s elapsed, 125s from first job to last, 185 runner seconds across 2 jobs',
  )
  expect(gate_report({ ...result, attempt: 2 }).text).not.toContain('runner seconds')
  expect(gate_report({ ...result, createdAt: 'bad' }).text).not.toContain('runner seconds')
  for (const end of [undefined, 'bad', '2026-12-10T18:00:10Z', '2026-12-10T19:00:00Z']) {
    jobs[1]!.completedAt = end
    const report = gate_report(result)
    expect(report.text).not.toContain('runner seconds')
    expect(report.exit_code).toBe(0)
  }
})

test('a job the workflow left out neither passes nor fails the run', () => {
  const branch = [...planned('unit []'), job('browser, Mac WebKit', 'skipped')]
  expect(gate_report(run('completed', 'success', branch)).exit_code).toBe(0)
  const failed = [job('unit', 'failure'), job('browser, Mac WebKit', 'skipped')]
  expect(gate_report(run('completed', 'failure', failed)).text).toContain('1 of 1 jobs')
  expect(gate_report(run('completed', 'success', [job('unit', 'skipped')])).exit_code).toBe(1)
})

test('every job announced by the branch must finish even if GitHub calls it green', () => {
  const exit = (jobs: GateJob[]) => gate_report(run('completed', 'success', jobs)).exit_code
  const focused = planned('focused ["phone","workflows"]')
  const phone = job('phone journey, Linux Chromium', 'success')
  const second = job('workflows journey, Linux Chromium', 'success')
  expect(exit([...focused, phone, second])).toBe(0)
  expect(exit([...focused, phone, phone])).toBe(1)
  expect(exit([...focused, phone, { ...second, conclusion: 'skipped' }])).toBe(1)
  for (const plan of ['focused []', 'unit ["phone"]', 'changed []', 'focused ["a/b"]', '']) {
    expect(exit(planned(plan))).toBe(1)
  }
  const linux = main_jobs.filter((name) => !/Mac WebKit|macos|^browser /.test(name))
  for (let n = 1; n <= 12; n++) linux.push('browser ' + n + ' of 12, Linux Chromium')
  expect(exit(main_jobs.map((name) => job(name, 'success')))).toBe(1)
  const jobs = linux.map((name) => job(name, 'success'))
  expect(exit(jobs)).toBe(0)
  for (const required of jobs) expect(exit(jobs.filter((one) => one !== required))).toBe(1)
  const web_job = /Chromium|^simulation /
  const web = [...planned('web []'), ...jobs.filter((one) => web_job.test(one.name))]
  expect(exit(web)).toBe(0)
  for (const required of web) expect(exit(web.filter((one) => one !== required))).toBe(1)
})

// Derive the names independently from the actual workflow so a new machine,
// a missing one or a rename forces a review of the expected set as well.
test.each(['main', 'branch'])('a green summary needs every machine on %s', (headBranch) => {
  type Machine = { name: string; strategy?: { matrix: Record<string, string[] | string> } }
  const text = readFileSync('.github/workflows/gate.yml', 'utf8')
  const workflow = Bun.YAML.parse(text) as { jobs: Record<string, Machine> }
  expect(text).toContain('Linux plan ${{ steps.scope.outputs.scope }} ' +
    '${{ steps.scope.outputs.journeys }}')
  expect(text).toContain('Main plan mac-only ${{ steps.scope.outputs.branch_run }}')
  expect(text).toContain('Linux base ${{ steps.scope.outputs.baseline }}')
  const jobs: GateJob[] = []
  for (const [key, machine] of Object.entries(workflow.jobs)) {
    if (key === 'focused' || (key === 'browser_mac' && headBranch !== 'main')) continue
    const matrix = machine.strategy?.matrix
    if (!matrix) {
      jobs.push(job(machine.name, 'success'))
      continue
    }
    const [axis] = Object.keys(matrix)
    const values = matrix[axis!]!
    const side = headBranch === 'main' ? 0 : 1
    const hosts = Array.isArray(values) ? values : JSON.parse(values.match(/\[.*?\]/g)![side]!)
    for (const host of hosts) {
      const name = machine.name.replace('${{ matrix.' + axis + ' }}', host)
        .replace('${{ strategy.job-total }}', String(hosts.length))
      jobs.push(job(name, 'success'))
    }
  }
  const result = { ...run('completed', 'success', jobs), headBranch }
  expect(gate_report(result).exit_code).toBe(0)
  for (const required of jobs) {
    const rest = jobs.filter((one) => one !== required)
    const skipped = { ...required, conclusion: 'skipped' }
    expect(gate_report({ ...result, jobs: rest }).exit_code).toBe(1)
    expect(gate_report({ ...result, jobs: [...rest, skipped] }).exit_code).toBe(1)
    expect(gate_report({ ...result, jobs: [...rest, rest[0]!] }).exit_code).toBe(1)
  }
})

test('main passes with Mac jobs only when scope announced Main plan mac-only', () => {
  const scope = {
    ...job('scope', 'success'),
    steps: [{ name: 'Main plan mac-only 9876', status: 'completed', conclusion: 'success' }],
  }
  const mac = mac_jobs.map((name) => job(name, 'success'))
  const skipped = [job('unit, ubuntu-24.04', 'skipped')]
  const ok = { ...run('completed', 'success', [scope, ...mac, ...skipped]), headBranch: 'main' }
  expect(gate_report(ok).exit_code).toBe(0)
  for (const required of mac) {
    const rest = [scope, ...mac.filter((one) => one !== required)]
    expect(gate_report({ ...ok, jobs: rest }).exit_code).toBe(1)
  }
  // A malformed or missing Main plan step falls back to requiring every Linux + Mac job.
  const bad = {
    ...scope,
    steps: [{ name: 'Main plan mac-only ', status: 'completed', conclusion: 'success' }],
  }
  expect(gate_report({ ...ok, jobs: [bad, ...mac] }).exit_code).toBe(1)
})

test('a run stopped or let go of is not a pass', () => {
  for (const conclusion of ['cancelled', 'timed_out', 'skipped', null]) {
    const report = gate_report(run('completed', conclusion, [job('unit', conclusion)]))
    expect(report.exit_code).toBe(1)
  }
})

test('a run not finished says so, and is neither pass nor failure', () => {
  const jobs = [job('unit', 'success'), job('browser', null, 'in_progress')]
  const report = gate_report(run('in_progress', null, jobs))
  expect(report.exit_code).toBe(2)
  expect(report.text).toContain('running   browser')
})

test('an early check is reported once per job and never passes the gate', () => {
  const seen = new Set<string>()
  const linux = job('unit, ubuntu', null, 'in_progress')
  const check = { name: 'Check transitions and services', status: 'completed' }
  linux.steps = [
    { ...check, name: 'Checkout', conclusion: 'success' },
    { ...check, conclusion: 'success' },
    { ...check, name: 'Typecheck and build', status: 'in_progress', conclusion: null },
  ]
  const jobs = [linux, { ...linux, name: 'unit, Mac', databaseId: 2 }]
  const active = run('in_progress', null, jobs)
  const lines = progress(active, seen)
  expect(lines).toHaveLength(2)
  expect(lines[0]).toContain('Check transitions and services')
  expect(lines[1]).toContain('Mac')
  expect(progress(active, seen)).toEqual([])
  expect(gate_report(active).exit_code).toBe(2)
  linux.steps.push({ ...check, name: 'Install', conclusion: 'failure' })
  const lines_failed = progress(active, seen)
  expect(lines_failed[0]).toContain('failure')
  expect(lines_failed[0]).toContain('https://x/7/job/1')
  expect(progress(active, seen)).toEqual([])
  expect(gate_report(run('completed', 'failure', jobs)).exit_code).toBe(1)
})

test('a first failing file is visible while other tests run and cannot turn green', () => {
  const seen = new Set<string>()
  const name = 'browser 1 of 10, Linux Chromium'
  const shard = job(name, null, 'in_progress')
  const first = 'tests/faults.e2e.ts:97'
  const finish = { name: 'Finish after ' + first, status: 'in_progress', conclusion: null }
  shard.steps = [
    { name: 'Run independent journeys', status: 'completed', conclusion: 'failure' },
    finish,
  ]
  const active = run('in_progress', null, [shard])
  const message = 'failure  ' + name + ' / ' + first + '  https://x/7/job/1'
  expect(progress(active, seen)).toEqual([message])
  expect(progress(active, seen)).toEqual([])
  expect(gate_report(active).text).toContain(first)
  expect(gate_report(active).exit_code).toBe(2)
  const jobs = main_jobs.map((name) => job(name, 'success'))
  const one = jobs.find((entry) => entry.name === name)!
  one.steps = [{ ...finish, status: 'completed', conclusion: 'success' }]
  const final = { ...run('completed', 'success', jobs), headBranch: 'main' }
  expect(gate_report(final).exit_code).toBe(1)
  one.steps = [{ ...finish, status: 'completed', conclusion: 'skipped' }]
  expect(gate_report(final).exit_code).toBe(0)
  one.steps = [{ ...finish, status: 'skipped', conclusion: 'skipped' }]
  expect(progress(final, new Set())).toEqual([])
})

test('a job that times out without a step result has an immediate link too', () => {
  const seen = new Set<string>()
  const failed = run('in_progress', null, [job('browser', 'timed_out')])
  expect(progress(failed, seen)).toEqual(['timed_out  browser  https://x/7/job/1'])
  expect(progress(failed, seen)).toEqual([])
})

test('a Bun timeout shows its deadline once, even when another group finishes last', () => {
  const filler = Array.from({ length: 60 }, (_, i) => '(pass) unrelated ' + i)
  const failed = '(fail) a focused gate [6220.94ms]'
  const detail = '  ^ this test timed out after 5000ms.'
  const shown = failure_lines([
    ...filler, failed, detail, ...filler, '1 tests failed:', failed, detail, ...filler,
    '##[error]Process completed with exit code 1.',
  ])
  expect(shown.slice(0, 2)).toEqual([failed, detail])
  expect(shown.filter((line) => line === failed)).toHaveLength(1)
  expect(shown.at(-1)).toContain('exit code 1')
})

test('a failed job shows each failure with its own error, then the end of the log', () => {
  const filler = Array.from({ length: 100 }, (_, index) => `(pass) test ${index}`)
  const unit = [...filler, 'error: expected 1', '(fail) a unit test [5ms]', ...filler]
  const shown = failure_lines(unit)
  expect(shown).toContain('error: expected 1')
  expect(shown).toContain('(fail) a unit test [5ms]')
  expect(shown.length).toBeLessThanOrEqual(31 + 1 + 15)

  const heading = '  1) [webkit] › tests/a.e2e.ts:1:1 › a journey'
  const journey = [...filler, heading, 'Error: no', ...filler]
  expect(failure_lines(journey)).toContain('Error: no')
  const short = [heading, 'Error: no', '##[error]process exited']
  expect(failure_lines(short)).toEqual([...short, ''])
  // A log of failures without end is cut at six.
  const many = Array.from({ length: 50 }, (_, index) => `(fail) test ${index}`)
  expect(failure_lines(many).filter((line) => line === '').length).toBe(6)
})
