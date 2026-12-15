// Run only the requested journeys. This module is used by Bun and by Playwright as a reporter.
// No application entry point imports the probes. The report contains timings and fixture names.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rust_binary } from './fixtures/rtc_trial'
import type {
  FullConfig, FullResult, Reporter, TestCase, TestResult,
} from '@playwright/test/reporter'

const cases = {
  reopen: 'a phone reopens a board after idle close',
  away: 'opens a large board on',
  rtc: 'a phone draws while downloading',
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
  pixels: 'dense stage image matches native export|pattern fills on demand|plain preview labels',
}
const usual = ['away', 'pages', 'switch', 'stage', 'follow'] as const
const help = [
  'bun run latency [' + [...Object.keys(cases), 'all'].join('|') + ']',
  'bun run latency report [test-results/latency.json ...] for p50, p95 and worst times.',
  'Add --project=webkit or --project=chromium and --repeat-each=2 as needed.',
  'Use --profile to locate slow renders. It records both screens for follow and linked.',
  'Use rtc for both transports. BOARD_RTC=all includes Rust with TS framing.',
  'Select werift, rust, rust-parts or rust-host for one. rust-host uses local interfaces.',
  'Use media to add 900 ms to each picture and video request in setup.',
  'Use slow for the first two linked boards at 7x CPU slowdown in Chromium.',
  'Times are in milliseconds. JSON and any profiles are under test-results/.',
].join('\n')

function run() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) return console.log(help)
  const name = args[0]?.startsWith('-') ? 'all' : (args.shift() ?? 'all')
  if (name === 'report') return report(args.length ? args : ['test-results/latency.json'])
  const pattern =
    name === 'all'
      ? usual.map((key) => cases[key]).join('|')
      : Object.hasOwn(cases, name)
        ? cases[name as keyof typeof cases]
        : null
  if (!pattern) throw new Error(help)
  const profile = args.includes('--profile')
  const adapter = process.env.BOARD_RTC ?? (name === 'rtc' ? 'both' : 'werift')
  const modes = ['both', 'all', 'rust', 'rust-parts', 'rust-host', 'werift']
  if (!modes.includes(adapter)) throw new Error('Unknown RTC transport')
  if (['both', 'all'].includes(adapter) && name !== 'rtc') throw new Error('Select one peer')
  if (adapter !== 'werift') {
    const rust = spawnSync('cargo', ['build', '--locked', '--release'], {
      cwd: 'native/rtc', stdio: 'inherit',
    })
    if (rust.error) throw rust.error
    if (rust.status !== 0) process.exit(rust.status ?? 1)
  }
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
        BOARD_RTC: adapter,
        BOARD_RTC_LOAD: name === 'rtc' ? '1' : '0',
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

function phases(values: Data, prefix = '') {
  const sync = values[prefix + 'sync_ms']
  const message = values[prefix + 'message_ms']
  const ready = values[prefix ? prefix + 'ms' : 'ready_ms']
  if (
    typeof sync !== 'number' || typeof message !== 'number' || typeof ready !== 'number' ||
    sync < 0 || message < sync || ready < message
  ) {
    throw new Error('Missing or unordered drawing times')
  }
  const opened = values[prefix + 'opened_ms']
  if (opened !== undefined) {
    if (typeof opened !== 'number' || opened < sync || opened > message) {
      throw new Error('Unordered socket open time')
    }
    values[prefix + 'to_open_ms'] = opened - sync
    values[prefix + 'after_open_ms'] = message - opened
  }
  values[prefix + 'to_message_ms'] = message - sync
  values[prefix + 'to_paint_ms'] = ready - message
}

// Keep the original timestamps. Isolate time before socket creation, to the first message,
// and from its arrival to a visible drawing. A missing measurement is never a zero.
export function latency_rows(output: string, engine: string, repeat: number): Sample[] {
  const rows: Sample[] = []
  const followed = new Set<string>()
  const speed = '(?:(?:a cellular|an open) line|4(?:00)?mbps-(?:70|0)ms)'
  const labels = 'paired|local|stage|followed|real ' + speed + ' (?:first|return)'
  const pattern = new RegExp('^(' + labels + ') (\\{.*\\})$')
  for (const line of output.split('\n')) {
    const match = pattern.exec(line)
    if (!match) continue
    const values: Data = JSON.parse(match[2]!)
    if ('ready_ms' in values) phases(values)
    for (const prefix of ['stage_', 'draw_']) {
      if (prefix + 'sync_ms' in values || prefix + 'message_ms' in values) phases(values, prefix)
    }
    const label = [
      match[1],
      values.adapter,
      values.step ?? values.pass,
      values.picker && 'picker ' + values.picker,
      values.board,
      values.followed && 'follow ' + values.followed,
      typeof values.followed === 'string' && followed.has(values.followed) && 'return',
      values.cpu_slowdown && 'cpu ' + values.cpu_slowdown + 'x',
    ]
      .filter(Boolean)
      .join(' ')
    if (typeof values.followed === 'string') followed.add(values.followed)
    rows.push({ scenario: label, engine, repeat, values })
  }
  return rows
}

type Report = {
  profile: boolean
  samples: Sample[]
  failures: unknown[]
  // The original reports predate the run status and bundle stamp.
  status?: string
  bundle?: string
  rust?: string
}

// The production entry names the content-hashed scripts and styles.
function bundle_stamp() {
  return createHash('sha256').update(readFileSync('dist/index.html')).digest('hex')
}

// A peer rebuild leaves dist unchanged. Stamp the executable outside the measurement.
function rust_stamp() {
  const adapter = process.env.BOARD_RTC
  if (adapter && adapter !== 'werift') {
    return createHash('sha256').update(readFileSync(rust_binary)).digest('hex')
  }
}

// Use nearest ranks. Expose both the sample count and maximum, and withhold
// p95 until at least one observation would fall above it.
export function distribution(values: number[]) {
  if (!values.length || values.some((ms) => !Number.isFinite(ms))) {
    throw new Error('Expected finite measurements')
  }
  const sorted = values.slice().sort((a, b) => a - b)
  const n = sorted.length
  const rank = (percent: number) => sorted[Math.ceil(n * percent / 100) - 1]!
  return { n, p50: rank(50), p95: n >= 20 ? rank(95) : null, max: rank(100) }
}

export function latency_groups(reports: Report[]) {
  const groups = new Map<string, number[]>()
  const peers = new Set<string | undefined>()
  for (const { profile, failures, samples, status, bundle, rust } of reports) {
    if (samples.some((row) => String(row.values.adapter).startsWith('rust'))) peers.add(rust)
    if (peers.size > 1) throw new Error('Different Rust peers')
    if (bundle !== reports[0]?.bundle) throw new Error('Different application bundles')
    const incomplete = status !== undefined && status !== 'passed'
    if (incomplete || profile !== false || failures.length || !samples.length) {
      throw new Error('Use complete, passing, unprofiled runs of the same build')
    }
    const seen = new Set<string>()
    for (const { engine, scenario, repeat, values } of samples) {
      let label = engine + ',' + scenario
      // Older reports gave the following desktop's first and return
      // visits the same name. Preserve the order within each repeat.
      const key = repeat + ',' + label
      if (values.followed && seen.has(key)) label += ' return'
      seen.add(key)
      for (const [measure, ms] of Object.entries(values)) {
        if (typeof ms !== 'number') continue
        if (!measure.endsWith('_ms') && !measure.endsWith('_mbps')) continue
        const group = label + ',' + measure
        if (!groups.has(group)) groups.set(group, [])
        groups.get(group)!.push(ms)
      }
    }
  }
  return groups
}

function report(paths: string[]) {
  const files = new Set(paths.map((path) => realpathSync(path)))
  if (files.size !== paths.length) throw new Error('Repeated report file')
  const groups = latency_groups([...files].map((path) => JSON.parse(readFileSync(path, 'utf8'))))
  console.log('engine,visit,measure,n,p50,p95,max')
  for (const label of [...groups.keys()].sort()) {
    const { n, p50, p95, max } = distribution(groups.get(label)!)
    console.log([label, n, p50, p95, max].join(','))
  }
}

export default class Latency implements Reporter {
  private rows: Sample[] = []
  private failures: { name: string; engine: string; samples: Sample[] }[] = []
  private directory = ''
  private bundle = ''
  private rust?: string
  private invalid = false

  onBegin(config: FullConfig) {
    this.directory = config.projects[0]!.outputDir
    this.bundle = bundle_stamp()
    this.rust = rust_stamp()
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

  async onEnd(result: FullResult) {
    mkdirSync(this.directory, { recursive: true })
    const file = join(this.directory, 'latency.json')
    if (this.bundle !== bundle_stamp()) {
      this.invalid = true
      console.error('Application bundle changed during the benchmark')
    }
    if (this.rust !== rust_stamp()) {
      this.invalid = true
      console.error('Rust peer changed during the benchmark')
    }
    const report = {
      status: this.invalid || !this.rows.length ? 'failed' : result.status,
      bundle: this.bundle,
      rust: this.rust,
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
        for (const prefix of ['stage_', 'draw_']) {
          if (values[prefix + 'to_paint_ms'] === undefined) continue
          console.log(
            tag, prefix.slice(0, -1), 'to socket + message + paint',
            values[prefix + 'sync_ms'], '+', values[prefix + 'to_message_ms'], '+',
            values[prefix + 'to_paint_ms'], '=', values[prefix + 'ms'], 'ms',
          )
        }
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
