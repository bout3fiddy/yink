// Same Chromium, probes and fixtures for both revisions. Only the server process and its
// built app change with the working directory. Alternate the order on confirmation to avoid
// calling one slow start or a busy neighbour a regression.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Each measurement names its journey and one JSON row from tests/board_latency.e2e.ts.
// Compare the same pass of the same board. In particular a warm preview can hide a stall.
const probes = [
  ['board latency on paired', 'paired', 'shell_ms'],
  ['board latency on local', 'local', 'shell_ms'],
  ['board latency on stage', 'stage', 'shell_ms'],
  ['board latency on paired', 'paired first book', 'ready_ms'],
  ['board latency on paired', 'paired first archive', 'ready_ms'],
  ['board latency on paired', 'paired first archive', 'live_bytes'],
  ['board latency on paired', 'paired return archive', 'ready_ms'],
  ['board latency on paired', 'paired picker first', 'first_ms'],
  ['board latency on paired', 'paired picker first', 'all_ms'],
  ['board latency on paired', 'paired picker return', 'all_ms'],
  ['board latency on local', 'local first dense', 'ready_ms'],
  ['board latency on stage', 'stage first dense', 'ready_ms'],
  ['board latency on stage', 'stage first dense', 'after_gap_ms'],
  ['board latency on stage', 'stage return dense', 'ready_ms'],
  ['board latency on stage', 'stage return dense', 'after_gap_ms'],
  ['paired phone with following stage', 'followed book', 'stage_ms'],
  ['paired phone with following stage', 'followed dense', 'stage_ms'],
  ['paired phone with following stage', 'followed dense', 'stage_gap_ms'],
  ['presentation requests with two windows', 'two windows both', 'queued_ms'],
  ['presentation requests with three windows', 'three windows all three', 'queued_ms'],
  ['presentation requests with quick switches', 'quick switches after four switches', 'queued_ms'],
] as const

type Probe = (typeof probes)[number]
type Measure = (revision: 'main' | 'candidate', journeys: string[]) => string

// On 49789471204 each version took 42s on the stage, 35s on the two touch screens, and 22s
// on Follow and the status reads. Keep each journey and its confirmation together.
function partition([journey]: Probe) {
  if (journey === 'board latency on stage') return 'stage'
  return journey.startsWith('board latency on ') ? 'screens' : 'windows'
}

// Ignore Playwright's progress lines, require exactly one finite sample per probe.
function samples(log: string, selected: readonly Probe[]) {
  const rows = new Map<string, Record<string, unknown>>()
  const record = /^(paired|local|stage|followed|\w+ windows .+|quick switches .+) (\{.*\})$/
  for (const line of log.split('\n')) {
    const match = record.exec(line)
    if (!match) continue
    const row = JSON.parse(match[2]!)
    const parts = row.picker ? ['picker', row.picker] : [row.pass, row.board]
    const key = [match[1], ...parts].filter(Boolean).join(' ')
    if (rows.has(key)) throw new Error(`Duplicate benchmark row: ${key}`)
    rows.set(key, row)
  }
  return selected.map(([, key, field]) => {
    const value = rows.get(key)?.[field]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`Missing or invalid benchmark: ${key} ${field}`)
    }
    return value
  })
}

// Both a relative and an absolute change. A 3 ms read can double without mattering, and
// the channel carries some unrelated messages in the same interval as a board open.
function limit(field: string, main: number) {
  const bytes = field === 'live_bytes'
  return main + Math.max(bytes ? 16_384 : 200, Math.ceil(main * (bytes ? 0.15 : 0.4)))
}

export function compare(measure: Measure, suite?: string) {
  const selected = suite === undefined
    ? probes : probes.filter((probe) => partition(probe) === suite)
  if (selected.length === 0) throw new Error('Unknown benchmark suite ' + suite)
  const first = suite === undefined ? [] : [...new Set(selected.map(([name]) => name))]
  const main = samples(measure('main', first), selected)
  const next = samples(measure('candidate', first), selected)
  const rows = selected.map(([, key, field], i) => ({
    key, field, main: [main[i]!], candidate: [next[i]!],
  }))
  const repeat = selected.filter(([, , field], i) => next[i]! > limit(field, main[i]!))
  if (repeat.length > 0) {
    const journeys = [...new Set(repeat.map(([name]) => name))]
    for (const revision of ['candidate', 'main'] as const) {
      const again = samples(measure(revision, journeys), repeat)
      repeat.forEach((probe, i) => rows[selected.indexOf(probe)]![revision].push(again[i]!))
    }
  }
  return rows.map(({ key, field, main, candidate }) => {
    const ceiling = limit(field, Math.max(...main))
    const failed = Math.min(...candidate) > ceiling
    return { name: key + ' ' + field, main, candidate, ceiling, failed }
  })
}

function run(main: string, suite?: string) {
  const results = compare((revision, journeys) => {
    console.log(`Measuring ${revision} (${journeys.join(', ') || 'all benchmarks'})`)
    const args = [
      'test', 'tests/board_latency.e2e.ts', '--config', resolve('playwright.config.ts'),
      '--project=chromium', '--reporter=list',
    ]
    if (journeys.length) args.push('--grep', `(?:${journeys.join('|')})$`)
    const done = spawnSync(resolve('node_modules/.bin/playwright'), args, {
      cwd: revision === 'main' ? main : process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...process.env,
        BOARD_LATENCY: '1',
        BOARD_LATENCY_BASELINE: revision === 'main' ? '1' : '0',
      },
    })
    if (done.error) throw done.error
    console.log(done.stdout)
    if (done.status !== 0) throw new Error(`${revision} failed to complete the benchmark`)
    return done.stdout
  }, suite)
  const table = ['| Board speed | Main | Candidate | Limit |', '|---|---:|---:|---:|']
  for (const { name, main, candidate, ceiling, failed } of results) {
    table.push(`| ${failed ? '**Slower** ' : ''}${name} | ${main} | ${candidate} | ${ceiling} |`)
  }
  const report = table.join('\n') + '\n'
  console.log(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report)
  const slow = results.filter((row) => row.failed)
  if (slow.length) throw new Error('Slower in both runs: ' + slow.map((row) => row.name).join(', '))
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Pass the built main checkout to compare against')
  run(process.argv[2], process.argv[3])
}
