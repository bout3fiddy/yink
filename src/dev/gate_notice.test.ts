import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestCase } from '@playwright/test/reporter'
import Notice from './gate_notice'

test('every job that gives early notice drains the same process before saving traces', () => {
  type Step = { name?: string; id?: string; run?: string; uses?: string; if?: string }
  const workflow = Bun.YAML.parse(readFileSync('.github/workflows/gate.yml', 'utf8')) as {
    jobs: Record<string, { steps: Step[] }>
  }
  for (const name of ['browser', 'focused', 'browser_mac']) {
    const steps = workflow.jobs[name]!.steps
    const at = steps.findIndex((step) => step.id === 'journeys')
    const start = steps[at]!
    const finish = steps[at + 1]!
    const traces = steps[at + 2]!
    expect(start.run).toStartWith('bash .github/journeys.sh bunx playwright test ')
    expect(start).not.toHaveProperty('continue-on-error')
    expect(finish.name).toBe('Finish after ${{ steps.journeys.outputs.first }}')
    expect(finish.if).toBe("${{ !cancelled() && steps.journeys.outputs.first != '' }}")
    expect(finish.run).toBe('bash .github/journeys.sh')
    expect(traces.if).toBe('failure()')
    expect(traces.uses).toStartWith('actions/upload-artifact@')
  }
})

test('only the first unexpected outcome names the next step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notice-'))
  const file = join(dir, 'first')
  const saved = process.env.YINK_FIRST_FAILURE
  const reporter = new Notice()
  const summary = join(dir, 'summary')
  const saved_summary = process.env.GITHUB_STEP_SUMMARY
  const report = (outcome: string, name: string, tries = 2) => reporter.onTestEnd({
    outcome: () => outcome, location: { file: name, line: 42 },
    retries: 1, results: Array(tries).fill({}),
  } as unknown as TestCase)
  try {
    process.env.YINK_FIRST_FAILURE = file
    process.env.GITHUB_STEP_SUMMARY = summary
    for (const outcome of ['skipped', 'expected']) report(outcome, 'tests/skip.e2e.ts')
    // A first failure has a try left. The second try passes, and is listed.
    report('unexpected', 'tests/retry.e2e.ts', 1)
    expect(existsSync(summary)).toBe(false)
    report('flaky', 'tests/retry.e2e.ts')
    expect(readFileSync(summary, 'utf8'))
      .toBe('- Passed only on its second try: `tests/retry.e2e.ts:42`\n')
    expect(existsSync(file)).toBe(false)
    report('unexpected', 'tests/a.e2e.ts')
    report('unexpected', 'tests/b.e2e.ts')
    expect(readFileSync(file, 'utf8')).toBe('tests/a.e2e.ts:42\n')
    new Notice().onTestEnd({
      outcome: () => 'unexpected', location: { file: 'tests/a\nheader=b.e2e.ts', line: 1 },
      retries: 0, results: [{}],
    } as unknown as TestCase)
    expect(readFileSync(file, 'utf8')).toBe('browser\n')
  } finally {
    if (saved === undefined) delete process.env.YINK_FIRST_FAILURE
    else process.env.YINK_FIRST_FAILURE = saved
    if (saved_summary === undefined) delete process.env.GITHUB_STEP_SUMMARY
    else process.env.GITHUB_STEP_SUMMARY = saved_summary
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ordinary completion keeps the exact process status even with no test result', () => {
  for (const code of [0, 17]) {
    const dir = mkdtempSync(join(tmpdir(), 'journeys-'))
    try {
      const out = join(dir, 'outputs')
      const result = Bun.spawnSync({
        cmd: ['bash', '.github/journeys.sh', 'bash', '-c', 'echo last; exit ' + code],
        env: { ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: out },
      })
      expect(result.exitCode).toBe(code)
      expect(result.stdout.toString()).toBe('last\n')
      expect(existsSync(out)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('the first step fails before the process ends and the second waits for its real exit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'journeys-'))
  const out = join(dir, 'outputs')
  const env = { ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: out }
  const run = (...args: string[]) =>
    Bun.spawnSync({ cmd: ['bash', '.github/journeys.sh', ...args], env })
  const command = [
    'echo "first case"',
    'echo "tests/a.e2e.ts:7" > "$YINK_FIRST_FAILURE"',
    'for try in {1..100}; do',
    '  if [[ -f "$RUNNER_TEMP/next" ]]; then echo "later case"; exit 19; fi',
    '  sleep 0.05',
    'done',
    'exit 20',
  ].join('\n')
  try {
    const first = run('bash', '-c', command)
    writeFileSync(join(dir, 'next'), '')
    const last = run()
    expect(first.exitCode).toBe(1)
    expect(first.stdout.toString()).toBe('first case\nFirst failure in tests/a.e2e.ts:7\n')
    expect(readFileSync(out, 'utf8')).toBe('first=tests/a.e2e.ts:7\n')
    expect(last.exitCode).toBe(19)
    expect(last.stdout.toString()).toBe('later case\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 10_000)
