// Run only the requested journeys. This module is used by Bun and by Playwright as a reporter.
// No application entry point imports the probes. The report contains timings and fixture names.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FullConfig, Reporter, TestCase, TestResult } from '@playwright/test/reporter'

const cases = {
  away: 'opens a large board on',
  keeper: 'the Mac prepares an illustrated archive',
  setup: 'two desktops follow a paired phone',
  media: 'two desktops follow a paired phone',
  pages: 'real pages kept by the Mac on paired',
  switch: 'real boards on paired',
  stage: 'real boards on stage',
  slow: 'follow a phone with both CPUs slowed',
  linked: 'paired phone with following stage',
  follow: 'desktop follows a phone between real boards',
  local: 'real boards on local',
  pixels: 'dense stage image matches native export|pattern fills on demand',
}
const usual = ['away', 'pages', 'switch', 'stage', 'follow'] as const
const help = [
  'bun run latency [' + [...Object.keys(cases), 'all'].join('|') + ']',
  'Add --project=webkit or --project=chromium and --repeat-each=2 as needed.',
  'Use --profile to locate slow renders. It records both screens for follow and linked.',
  'Use media to add 900 ms to each picture and video request in setup.',
  'Use slow for the first two linked boards at 7x CPU slowdown in Chromium.',
  'Times are in milliseconds. JSON and any profiles are under test-results/.',
].join('\n')

function run() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) return console.log(help)
  const name = args[0]?.startsWith('-') ? 'all' : (args.shift() ?? 'all')
  const pattern =
    name === 'all'
      ? usual.map((key) => cases[key]).join('|')
      : Object.hasOwn(cases, name)
        ? cases[name as keyof typeof cases]
        : null
  if (!pattern) throw new Error(help)
  const profile = args.includes('--profile')
  const build = spawnSync('bun', ['run', 'build', ...(profile ? ['--minify', 'false'] : [])], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (build.status !== 0) {
    console.error(build.stdout?.toString())
    process.exit(build.status ?? 1)
  }
  const tests = ['setup', 'media', 'keeper'].includes(name)
    ? ['tests/real_setup.e2e.ts']
    : ['tests/board_latency.e2e.ts', 'tests/paired_open.e2e.ts']
  const result = spawnSync(
    'bunx',
    [
      'playwright',
      'test',
      ...tests,
      '--grep',
      pattern,
      '--reporter=list,./tests/latency.ts',
      ...args.filter((arg) => arg !== '--profile'),
    ],
    {
      env: {
        ...process.env,
        BOARD_LATENCY: '1',
        BOARD_PROFILE: profile ? '1' : '0',
        BOARD_SLOW_MEDIA: name === 'media' ? '1' : '0',
      },
      stdio: 'inherit',
    },
  )
  process.exit(result.status ?? 1)
}

type Data = Record<string, string | number>
type Sample = { scenario: string; engine: string; repeat: number; values: Data }

// Keep the original timestamps. Isolate time before socket creation, to the first message,
// and from its arrival to a visible drawing. A missing measurement is never a zero.
export function latency_rows(output: string, engine: string, repeat: number): Sample[] {
  const rows: Sample[] = []
  const pattern =
    /^(paired|local|stage|followed|real (?:a cellular|an open) line (?:first|return)) (\{.*\})$/
  for (const line of output.split('\n')) {
    const match = pattern.exec(line)
    if (!match) continue
    const values: Data = JSON.parse(match[2]!)
    const { sync_ms, message_ms, ready_ms } = values
    if (typeof ready_ms === 'number') {
      if (
        typeof sync_ms !== 'number' ||
        typeof message_ms !== 'number' ||
        sync_ms < 0 ||
        message_ms < sync_ms ||
        ready_ms < message_ms
      ) {
        throw new Error('Missing or unordered drawing times')
      }
      values.to_message_ms = message_ms - sync_ms
      values.to_paint_ms = ready_ms - message_ms
    }
    const label = [
      match[1],
      values.step,
      values.picker && 'picker ' + values.picker,
      values.board,
      values.followed && 'follow ' + values.followed,
      values.cpu_slowdown && 'cpu ' + values.cpu_slowdown + 'x',
    ]
      .filter(Boolean)
      .join(' ')
    rows.push({ scenario: label, engine, repeat, values })
  }
  return rows
}

export default class Latency implements Reporter {
  private rows: Sample[] = []
  private failures: { name: string; engine: string; samples: Sample[] }[] = []
  private directory = ''
  private invalid = false

  onBegin(config: FullConfig) {
    this.directory = config.projects[0]!.outputDir
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status === 'skipped') return
    const engine = test.parent.project()!.name
    try {
      const rows = latency_rows(result.stdout.join(''), engine, test.repeatEachIndex + 1)
      if (result.status !== 'passed') {
        this.failures.push({ name: test.title, engine, samples: rows })
        return
      }
      if (!rows.length) throw new Error('No latency samples for ' + test.title)
      this.rows.push(...rows)
    } catch (error) {
      this.invalid = true
      console.error(error)
    }
  }

  async onEnd() {
    mkdirSync(this.directory, { recursive: true })
    const file = join(this.directory, 'latency.json')
    const report = {
      profile: process.env.BOARD_PROFILE === '1',
      samples: this.rows,
      failures: this.failures,
    }
    writeFileSync(file, JSON.stringify(report, null, 2) + '\n')
    console.log('Timing report ' + file)
    for (const { scenario, engine, repeat, values } of this.rows) {
      const { ready_ms, sync_ms, to_message_ms, to_paint_ms, first_ms, all_ms, stage_ms } = values
      const tag = [engine, repeat, scenario].join(' ')
      if (ready_ms !== undefined) {
        const gap =
          values.after_gap_ms === undefined
            ? values.before_gap_ms
            : Math.max(Number(values.before_gap_ms), Number(values.after_gap_ms))
        console.log(
          tag,
          'to socket + message + paint',
          sync_ms,
          '+',
          to_message_ms,
          '+',
          to_paint_ms,
          '=',
          ready_ms,
          values.after_gap_ms === undefined ? 'ms, gap before paint' : 'ms, max frame gap',
          gap,
          'ms',
        )
      } else if (first_ms !== undefined) console.log(tag, 'first', first_ms, 'all', all_ms, 'ms')
      else if (stage_ms !== undefined) {
        const { phone_ms, stage_gap_ms, gap_ms, gap_at_ms } = values
        console.log(
          tag, 'phone', phone_ms, 'ms, desktop', stage_ms, 'ms, desktop gap',
          stage_gap_ms ?? gap_ms, 'ms at', gap_at_ms, 'ms',
        )
      }
    }
    if (this.invalid || !this.rows.length) return { status: 'failed' as const }
  }
}

if (import.meta.main) run()
