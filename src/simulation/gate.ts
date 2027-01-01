import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { FoundIn, Share, Tried } from './reach'
import { replay } from './world/options'

export type Chosen = readonly (readonly [seed: number, work_s: number])[]
const chosen_file = path.join(import.meta.dir, 'gate_runs.json')
export const chosen_read = (): Chosen =>
  JSON.parse(fs.readFileSync(chosen_file, 'utf8')) as Chosen
export const runs_red = 2
const shown_last = 5
export const reach_min = 0.78
const tried_count = 360
const choose_anew = [
  'Choose the runs anew if they no longer fit Yink, and never lower that mark:',
  `  bun run simulate --from 1 --count ${tried_count} --reach tmp/tried.json --each`,
  '  bun src/simulation/gate.ts choose tmp/tried.json',
]

type Fault = { readonly words: string; readonly seeds: readonly number[] }
export type Decision = {
  readonly red: boolean
  readonly warning: string | null
  readonly lines: readonly string[]
}

export function share_of(at: number, shares: number, chosen: Chosen): number[] {
  assert(at >= 1 && at <= shares && shares <= chosen.length, 'a share is one of all')
  const all = Array.from({ length: shares }, () => ({ seeds: [] as number[], work_s: 0 }))
  for (const [seed, work_s] of [...chosen].sort((one, other) => other[1] - one[1])) {
    const least = all.reduce((one, other) => other.work_s < one.work_s ? other : one)
    least.seeds.push(seed)
    least.work_s += work_s
  }
  return all[at - 1]!.seeds
}

const run_work_s_max = 60
const unended = 'a run does not end'
export const unended_of = (found: readonly FoundIn[]): ReadonlySet<number> =>
  new Set(found.filter(({ key }) => key === unended).flatMap(({ seeds }) => seeds))

export function work_s_of(
  tried: readonly Tried[], chosen: Chosen, without_end: ReadonlySet<number> = new Set(),
): number {
  const work_s = new Map(tried.map(({ seed, work_ms }) => [seed, work_ms / 1000]))
  return chosen.reduce((sum, [seed, before_s]) => {
    const again_s = work_s.get(seed)
    assert(again_s !== undefined || without_end.has(seed),
      'the runs of the gate are tried again too')
    return sum + (again_s ?? before_s)
  }, 0)
}

export function chosen_of(tried: readonly Tried[], work_s_max: number): Chosen {
  const light = tried.filter(({ work_ms }) => work_ms <= run_work_s_max * 1000)
  const left = new Map(light.map(({ seed, work_ms, reached }) =>
    [seed, { work_s: work_ms / 1000, bits: Buffer.from(reached, 'base64') }]))
  const all = Buffer.from(tried[0]?.reached ?? '', 'base64').fill(0)
  const chosen: [number, number][] = []
  for (let work_s = 0; left.size > 0;) {
    let best = { seed: -1, by: -1 }
    for (const [seed, run] of left) {
      const more = run.bits.reduce((sum, byte, at) => sum + bits_in[byte & ~all[at]!]!, 0)
      const by = (more + 0.5) / run.work_s
      if (by > best.by) best = { seed, by }
    }
    const run = left.get(best.seed)!
    left.delete(best.seed)
    work_s += run.work_s
    if (work_s > work_s_max) break
    run.bits.forEach((byte, at) => all[at]! |= byte)
    chosen.push([best.seed, Math.round(run.work_s * 10) / 10])
  }
  return chosen
}
const bits_in = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(2).replaceAll('0', '').length)

const of_simulation = ({ check, key }: FoundIn) =>
  check === 'the simulation itself' || key === unended

export function decide(shares: readonly Share[], runs: number, reach: number): Decision {
  const made = shares.reduce((sum, { count }) => sum + count, 0)
  const found = shares.flatMap((share) => share.found).filter(({ known }) => known === null)
  const own = found.filter(of_simulation)
  const own_seeds = new Set(own.flatMap(({ seeds }) => seeds))
  const steps = shares[0]?.steps ?? 0
  const own_red = own_seeds.size >= runs_red
  const listed = (faults: readonly Fault[]) => faults.flatMap(({ words, seeds }) =>
    [`${words}`, `  in ${seeds.length} of ${made} runs: ${replay(seeds[0]!, steps)}`])

  const yinks = together(found.filter((one) => !of_simulation(one)))
  const often = yinks.filter(({ seeds }) => seeds.length >= runs_red)
  const once = yinks.filter(({ seeds }) => seeds.length < runs_red)
  if (!own_red) once.push(...together(own))
  const part = reached_part(shares)
  const reasons = [
    ...made < runs ? [`${runs - made} of ${runs} runs are missing.`] : [],
    ...often.length > 0 ? [`${often.length} new found in ${runs_red} runs or more.`] : [],
    ...own_red ? [`The simulation itself failed in ${own_seeds.size} runs.`] : [],
  ]
  const warning =
    made >= runs && part < reach
      ? `The runs reach less than ${percent(reach)} of Yink's statements. That stops no change.`
      : null
  const red = [...own_red ? together(own) : [], ...often]
  const missing = [...new Set(shares.flatMap(({ not_simulated }) => not_simulated))].sort()
  return {
    red: reasons.length > 0,
    warning,
    lines: [
      ...once.length > 0
        ? ['In one run only, which does not count:', ...listed(by_run(once)), '']
        : [],
      ...listed(red.slice(shown_last)),
      ...listed(red.slice(0, shown_last)),
      ...missing.length > 0 ? [`Not simulated yet: ${missing.join('; ')}.`] : [],
      `${made} runs reached ${percent(part)} of Yink's ${shares[0]?.statements ?? 0} statements.`,
      ...warning === null ? [] : [warning, ...choose_anew],
      ...reasons.length > 0 ? reasons : ['Nothing new was found in more than one run.'],
    ],
  }
}

function by_run(once: readonly Fault[]): Fault[] {
  const runs = new Map<string, Fault[]>()
  for (const fault of once) {
    const run = `${fault.seeds}`
    runs.set(run, [...runs.get(run) ?? [], fault])
  }
  return [...runs.values()].map(([first, ...others]) => ({
    seeds: first!.seeds,
    words: others.length === 0 ? first!.words : `${first!.words} (and ${others.length} more)`,
  }))
}

function together(found: readonly FoundIn[]): Fault[] {
  const by_key = new Map<string, Fault>()
  for (const { key, words, seeds } of found) {
    const before = by_key.get(key)
    const all = [...before?.seeds ?? [], ...seeds].sort((a, b) => a - b)
    by_key.set(key, { words: before?.words ?? words, seeds: all })
  }
  return [...by_key.values()].sort((a, b) => b.seeds.length - a.seeds.length)
}

function reached_part(
  shares: readonly Pick<Share, 'source' | 'statements' | 'reached'>[],
): number {
  const [first] = shares
  if (first === undefined) return 0
  const all = new Uint8Array(Buffer.from(first.reached, 'base64').length)
  for (const { source, statements, reached } of shares) {
    assert(source === first.source && statements === first.statements, 'all count the same source')
    Buffer.from(reached, 'base64').forEach((byte, at) => all[at]! |= byte)
  }
  const count = all.reduce((sum, byte) => sum + bits_in[byte]!, 0)
  return count / first.statements
}

const percent = (part: number) => `${(Math.floor(part * 1000) / 10).toFixed(1)} %`

const shares_read = (files: readonly string[]): Share[] =>
  files.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')) as Share)

async function runs_make(seeds: readonly number[], file: string): Promise<void> {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
  const command = [
    process.execPath, path.join(import.meta.dir, 'main.ts'), '--seeds', seeds.join(','),
    '--workers', String(Math.min(4, os.availableParallelism())), '--reach', file,
  ]
  await Bun.spawn(command, {
    stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, NODE_ENV: 'test' },
  }).exited
  assert(fs.statSync(file).size > 0, 'the runs were made and written')
}

function choose(files: readonly string[]): void {
  const shares = shares_read(files)
  const [{ source, statements }] = shares as [Share]
  assert(shares.every((share) => share.source === source), 'all tried the same source')
  const runs = shares.flatMap((share) => share.runs ?? [])
  assert(runs.length > 0, 'what each run reached by itself is there')
  const without_end = unended_of(shares.flatMap(({ found }) => found))
  const chosen = chosen_of(runs, work_s_of(runs, chosen_read(), without_end))
  const lines = chosen.map((one) => `  ${JSON.stringify(one)}`).join(',\n')
  fs.writeFileSync(chosen_file, `[\n${lines}\n]\n`)
  const part = (some: readonly Tried[]) =>
    percent(reached_part(some.map(({ reached }) => ({ source: '', statements, reached }))))
  const seeds = new Set(chosen.map(([seed]) => seed))
  const taken = part(runs.filter(({ seed }) => seeds.has(seed)))
  console.log(`${chosen.length} of ${runs.length} runs reach ${taken}, all of them ${part(runs)}.`)
}

async function main([what, ...words]: string[]): Promise<number> {
  if (what === 'choose') {
    choose(words)
    return 0
  }
  const chosen = chosen_read()
  if (what === 'share') {
    await runs_make(share_of(Number(words[0]), Number(words[1]), chosen), words[2]!)
    return 0
  }
  assert(what === 'decide', 'share, decide or choose')
  const files = fs.readdirSync(words[0]!).filter((name) => name.endsWith('.json'))
  const shares = shares_read(files.map((name) => path.join(words[0]!, name)))
  const { red, warning, lines } = decide(shares, chosen.length, reach_min)
  console.log(lines.join('\n'))
  if (warning !== null && process.env.GITHUB_ACTIONS) console.error(`::warning::${warning}`)
  return red ? 1 : 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
