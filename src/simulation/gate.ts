// The simulation's part of the gate on GitHub (.github/workflows/gate.yml). Several computers make
// a share of the runs each, and one puts together what they found and decides.
//
//   bun src/simulation/gate.ts share 2 4 <file>   the second of four shares, written to the file
//   bun src/simulation/gate.ts decide <folder>    from the files of all shares
//
// The gate waits for these runs, so they are few and chosen: those that together reach the most of
// Yink for the time they take. Many more, always new ones, are made while computers are idle
// (main.ts). To choose anew, once they reach less than they did:
//
//   bun run simulate --from 1 --count 300 --reach tmp/tried.json --each
//   bun src/simulation/gate.ts choose tmp/tried.json

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { FoundIn, Share, Tried } from './reach'
import { comparisons } from './world/comparisons'
import { replay } from './world/options'

// The runs of the gate, the most telling first: the seed, and for how many seconds the processor
// worked on it where it was tried. Every commit has the same, so that a red gate is red again.
export type Chosen = readonly (readonly [seed: number, work_s: number])[]
const chosen_file = path.join(import.meta.dir, 'gate_runs.json')
export const chosen_read = (): Chosen =>
  JSON.parse(fs.readFileSync(chosen_file, 'utf8')) as Chosen
// How long they may work, all together. GitHub's computers take about two and a half times as long
// as the one that tried them. Four of them, each with four processes, are done in some 100 seconds.
const chosen_s_max = 600
// In so many runs something must go wrong to make the gate red. One run in twenty or so still shows
// a kind of fault that was never seen before and comes about once in hundreds of runs. Any change
// moves such a one to other runs, so in one run it says nothing about the commit.
export const runs_red = 2
const shown_last = 5
// The runs are to reach about 80 % of Yink's statements. That is a rough floor: every change of
// Yink moves it a little, so only what is well below makes the gate red.
export const reach_min = 0.78

// Something that went wrong, with the seeds of all shares.
type Fault = { readonly words: string; readonly seeds: readonly number[] }
export type Decision = { readonly red: boolean; readonly lines: readonly string[] }

// The runs of a share. All shares work about as long, and each begins with its longest.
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

// Takes one run after another, each time the one that adds the most statements for its time.
export function chosen_of(tried: readonly Tried[], work_s_max: number): Chosen {
  const left = new Map(tried.map(({ seed, work_ms, reached }) =>
    [seed, { work_s: work_ms / 1000, bits: Buffer.from(reached, 'base64') }]))
  const all = Buffer.from(tried[0]?.reached ?? '', 'base64').fill(0)
  const chosen: [number, number][] = []
  for (let work_s = 0; left.size > 0;) {
    let best = { seed: -1, by: -1 }
    for (const [seed, run] of left) {
      const more = run.bits.reduce((sum, byte, at) => sum + bits_in[byte & ~all[at]!]!, 0)
      // One that adds nothing may still find something: then the shortest comes first.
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

// How a run fails that says nothing of Yink: it did not end, or a step of it threw.
const of_simulation = ({ check, key }: FoundIn) =>
  check === 'the simulation itself' || key === 'a run does not end'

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
    ...part < reach ? [`The runs reach less than ${percent(reach)} of Yink's statements.`] : [],
  ]
  // What decides stands last, the most frequent of it: `bun run gate` shows a log's last 15 lines.
  const red = [...own_red ? together(own) : [], ...often]
  return {
    red: reasons.length > 0,
    lines: [
      ...checks_report(shares),
      ...once.length > 0
        ? ['In one run only, which does not count:', ...listed(by_run(once)), '']
        : [],
      ...listed(red.slice(shown_last)),
      ...listed(red.slice(0, shown_last)),
      `${made} runs reached ${percent(part)} of Yink's ${shares[0]?.statements ?? 0} statements.`,
      ...reasons.length > 0 ? reasons : ['Nothing new was found in more than one run.'],
    ],
  }
}

// A check seen by fewer than runs_red seeds cannot by itself turn the gate red.
function checks_report(shares: readonly Share[]): string[] {
  if (!shares.every((share) => share.compared !== undefined)) return []
  const counts = comparisons.map((name) => {
    const seeds = new Set(shares.flatMap(({ compared }) => compared?.[name] ?? []))
    return { name, count: seeds.size }
  })
  const few = counts.filter(({ count }) => count < runs_red)
  return [
    'Seeds that made each comparison:',
    counts.map(({ name, count }) => `${name} ${count}`).join(', '),
    'Lost Play reply, stale instructions, prompt limit and to-do round trip require --explore.',
    ...few.length === 0 ? [] : [
      `Too few seeds to block a change on their own: ${few.map(({ name }) => name).join(', ')}.`,
    ],
    '',
  ]
}

// What goes wrong in a run often brings more with it: each run is told in one line.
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

// Each kind once, the most frequent first.
function together(found: readonly FoundIn[]): Fault[] {
  const by_key = new Map<string, Fault>()
  for (const { key, words, seeds } of found) {
    const before = by_key.get(key)
    const all = [...new Set([...before?.seeds ?? [], ...seeds])].sort((a, b) => a - b)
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

// Rounded down, so that what is under a limit never looks as if it met it.
const percent = (part: number) => `${(Math.floor(part * 1000) / 10).toFixed(1)} %`

const shares_read = (files: readonly string[]): Share[] =>
  files.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')) as Share)

// Makes some runs. What they find does not matter yet: only that the file is there afterwards.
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

function choose(file: string): void {
  const [{ runs, statements }] = shares_read([file]) as [Share]
  assert(runs !== undefined, 'what each run reached by itself is there')
  const chosen = chosen_of(runs, chosen_s_max)
  // One in a line.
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
    choose(words[0]!)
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
  const { red, lines } = decide(shares, chosen.length, reach_min)
  console.log(lines.join('\n'))
  return red ? 1 : 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
