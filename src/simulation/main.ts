import { stop as packer_stop } from 'esbuild'
import fs from 'node:fs'
import { given, memory_words, pieces_do, share_out } from './processes'
import {
  reach_written, reached_bits, reached_first, statements_marked, type Share, type Tried,
} from './reach'
import { kits_all } from './steps/all'
import { cut_down } from './world/cut_down'
import type { Finding } from './world/findings'
import {
  flag, number_after, numbers_after, steps_default, word_after,
} from './world/options'
import { plan_make, run } from './world/run'
import { packs_make, packs_of, texts_make, type Texts } from './yink/install'
import type { Marked } from './yink/instrument'
import { reached, reached_size } from './yink/pack'
import { git } from './yink/version'

type Given = { readonly texts: Texts; readonly statements: number }
type Told = {
  readonly findings: readonly Finding[]
  readonly not_simulated: readonly string[]
  readonly releases_old: readonly string[]
  readonly reached: readonly number[]
  readonly each: { readonly work_ms: number; readonly reached: readonly number[] } | null
}
type Found = { readonly first: Finding; readonly seeds: Set<number> }

const seconds_default = 30
const workers_default = 4
const seeds_max = 2 ** 31
const run_ms_max = 120_000
const cut_ms_max = 40_000

const words_max = 1500

const steps_count = number_after('steps') ?? steps_default
const memory_mb = number_after('memory')

async function worker(): Promise<void> {
  const { texts, statements } = given<Given>()
  reached_size(statements, 0)
  const packs = await packs_of(texts)
  await packer_stop()
  const first = reached_first()
  await pieces_do(async (seed: number): Promise<Told> => {
    reached.fill(0)
    const began = process.cpuUsage()
    const { findings, not_simulated } =
      await run(packs, kits_all, seed, plan_make(seed, kits_all, steps_count))
    const { user, system } = process.cpuUsage(began)
    return {
      findings, not_simulated, releases_old: packs.releases.old, reached: first(),
      each: !flag('each') ? null : {
        work_ms: Math.round((user + system) / 1000),
        reached: [...reached.keys()].filter((number) => reached[number]! > 0),
      },
    }
  })
}

type Sum = {
  runs: number
  too_large: number
  releases_old: readonly string[]
  readonly reached: Set<number>
  readonly found: Map<string, Found>
  readonly missing: Set<string>
  readonly each: { seed: number; work_ms: number; reached: ReadonlySet<number> }[]
}

function sum_up(sum: Sum, seed: number, told: Told | null, printed: string): void {
  if (told === null && memory_mb !== null && printed.includes(memory_words)) {
    sum.too_large += 1
    return
  }
  sum.runs += 1
  for (const number of told?.reached ?? []) sum.reached.add(number)
  for (const name of told?.not_simulated ?? []) sum.missing.add(name)
  sum.releases_old = told?.releases_old ?? sum.releases_old
  if (told?.each) sum.each.push({ seed, ...told.each, reached: new Set(told.each.reached) })
  for (const finding of told?.findings ?? [hung(printed)]) {
    const key = finding.known ?? finding.key
    const again = sum.found.get(key)
    if (again === undefined) sum.found.set(key, { first: finding, seeds: new Set([seed]) })
    else again.seeds.add(seed)
  }
}

function* seeds_wanted(count: number | null, from: number): Iterable<number> {
  const listed = numbers_after('seeds')
  if (listed !== null) return yield* listed
  for (let seed = from; count === null || seed < from + count; seed += 1) yield seed
}

async function many(): Promise<number> {
  const began = Date.now()
  const reach_file = word_after('reach')
  const marks = reach_file === null ? null : await statements_marked(false)
  const [from, count] = [number_after('from') ?? began % seeds_max, number_after('count')]
  const endless = count === null && !flag('seeds')
  const seconds = number_after('seconds') ?? (endless ? seconds_default : null)
  const sum: Sum = {
    runs: 0, too_large: 0, releases_old: [], reached: new Set(), found: new Map(),
    missing: new Set(), each: [],
  }
  const texts = await texts_make(undefined, marks?.instrument)
  await packer_stop()
  await share_out<number, Told>({
    file: import.meta.path, pieces: seeds_wanted(count, from),
    args: ['--worker', '--steps', String(steps_count), ...flag('each') ? ['--each'] : []],
    count: number_after('workers') ?? workers_default, work_ms_max: run_ms_max,
    given: { texts, statements: marks?.statements.length ?? 0 } satisfies Given,
    told: (seed, told, printed) => sum_up(sum, seed, told, printed),
    ...seconds === null ? {} : { until_ms: began + seconds * 1000 },
    ...memory_mb === null ? {} : { memory_mb },
  })
  const only = word_after('only')
  const all = [...sum.found.values()].filter(({ first }) => only === null || short(first) === only)
  const fresh = all.filter(({ first }) => first.known === null)
  for (const line of report(sum, all, fresh)) console.log(line)
  const took = ((Date.now() - began) / 1000).toFixed(1)
  console.log(`\n${sum.runs} runs in ${took} s, ${fresh.length} found.`)
  if (reach_file !== null) {
    fs.writeFileSync(reach_file, `${JSON.stringify(share_made(sum, marks!))}\n`)
  }
  if (flag('json')) for (const line of lines_json(fresh)) console.log(line)
  return sum.runs === 0 ? 2 : fresh.length === 0 ? 0 : 1
}

function share_made(sum: Sum, marks: Marked): Share {
  const tried = sum.each.map(({ seed, work_ms, reached }): Tried =>
    ({ seed, work_ms, reached: reached_bits(marks, reached) }))
  return {
    count: sum.runs, steps: steps_count, releases_old: sum.releases_old,
    not_simulated: [...sum.missing],
    found: [...sum.found.values()].map(({ first: { check, key, words, known }, seeds }) =>
      ({ check, key, words, known, seeds: [...seeds].sort((a, b) => a - b) }))
      .sort((one, other) => one.key < other.key ? -1 : 1),
    ...reach_written(marks, sum.reached),
    ...tried.length === 0 ? {} : { runs: tried.sort((one, other) => one.seed - other.seed) },
  }
}

const short = ({ key }: Finding): string => Bun.hash(key).toString(36)

function lines_json(found: readonly Found[]): string[] {
  const commit = git('rev-parse', 'HEAD')
  const same = ['steps', 'seconds', 'memory'].flatMap((name) => {
    const value = number_after(name)
    return value === null ? [] : [`--${name} ${value}`]
  })
  return found.map(({ first, seeds }) => JSON.stringify({
    key: cut_to(first.key), words: cut_to(first.words), commit,
    replay: ['bun src/simulation/main.ts', `--seeds ${Math.min(...seeds)}`, ...same,
      '--workers 1 --json', `--only ${short(first)}`].join(' '),
  }))
}

const stopped_words = /(?:It took too much memory\. )?It was stopped after .*/

const hung = (printed: string): Finding => ({
  check: 'the rest keeps working', key: 'a run does not end', at_ms: 0, step: 0,
  words: 'A run did not end: a program in it goes round for ever, or it was too much work. ' +
    (stopped_words.exec(printed)?.[0] ?? 'Its process ended by itself.'),
  detail: printed, known: null,
})

function report(sum: Sum, all: readonly Found[], fresh: Found[]): string[] {
  fresh.sort((a, b) => b.seeds.size - a.seeds.size)
  const steps = steps_count === steps_default ? '' : ` --steps ${steps_count}`
  return [
    ...fresh.flatMap(({ first, seeds }) => {
      const some = [...seeds].sort((a, b) => a - b).slice(0, 5).join(', ')
      return [
        `\n${first.words}`, `  in ${seeds.size} of ${sum.runs} runs; --seed ${some}${steps}`,
        ...flag('detail') ? [indent(first.detail)] : [],
      ]
    }),
    ...all.flatMap(({ first: { known }, seeds: { size } }) =>
      known === null ? [] : [`\nKnown, in ${size} of ${sum.runs} runs: ${known}`]),
    ...sum.missing.size === 0 ? [] : [`\nNot simulated yet: ${[...sum.missing].join('; ')}`],
    ...sum.releases_old.length > 0 || sum.runs === 0 ? []
      : ['\nNo older release was tried: this copy of the repository lacks its tags.'],
    ...sum.too_large === 0 ? []
      : [`\n${sum.too_large} runs were left: they took more than ${memory_mb} MB.`],
  ]
}

const cut_to = (text: string) => text.replaceAll('\0', '').slice(0, words_max)

const indent = (text: string) => text.split('\n').map((line) => `    ${line}`).join('\n')

async function one(seed: number): Promise<number> {
  const packs = await packs_make()
  const result = await run(packs, kits_all, seed, plan_make(seed, kits_all, steps_count))
  if (!flag('cut')) {
    console.log(result.log.join('\n'))
    for (const { words, detail, known } of result.findings) {
      console.log(`\n${words}${known === null ? '' : ' (known)'}\n${indent(detail)}`)
    }
    return result.findings.length === 0 ? 0 : 1
  }
  for (const { key, words, detail } of result.findings) {
    const best = await cut_down(packs, kits_all, result, key, cut_ms_max)
    const steps = best.plan.map(({ name, gap_ms }) => `${name}, ${gap_ms} ms`).join('; ')
    console.log(`\n${words}\n${indent(detail)}\n  needs ${best.plan.length} steps: ${steps}`)
    console.log(indent(best.log.join('\n')))
  }
  return result.findings.length === 0 ? 0 : 1
}

async function main(): Promise<number> {
  if (flag('worker')) {
    await worker()
    return 0
  }
  const seed = number_after('seed')
  return seed === null ? many() : one(seed)
}

process.exit(await main())
