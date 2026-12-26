// How good is the simulation? Asked in two ways that know of no real bug.
//
//   bun src/simulation/measure.ts reach --count 300
//       which statements of Yink the runs reach, by file
//   bun src/simulation/measure.ts breaks --count 200 --only src/server --seconds 600
//       breaks Yink in that many places that runs do reach, one at a time and chosen by chance, and
//       tells how many the runs notice. `--missed` lists those they did not, `--noticed` the
//       others. With `--rare` only breaks like real bugs are made: what comes seldom goes wrong.
//       With `--paired` take distinct places and choose seeds without timing them. Compare runs
//       only on the same product with the same sample ID, steps and no unfinished trials.
//       Use `--plan-out tmp/sample.json` on the first harness to save a paired sample. On another
//       harness use `--plan-in tmp/sample.json` instead of any selection or step options.
//       `--missed` gives the seed and first step boundary showing each observed difference.
//       To compare generators, use `--sites-from tmp/sample.json --tries 3 --explore` with
//       the original try limit. Keep every site and the same pool, draw the activating seeds
//       anew, even for sites with none before. `--plan-out` can save this second plan too.
//   bun src/simulation/measure.ts met --count 100 --only src/server
//       in how many places the runs reach, breaking it would have mattered there. The others are
//       listed by `--lines`: the runs never came into a situation in which it does.

import { readFileSync, writeFileSync } from 'node:fs'
import { prng_named } from './outside/chance'
import { given, memory_last, pieces_do, share_out } from './processes'
import { in_order, statements_marked } from './reach'
import { kits_all } from './steps/all'
import {
  empty_tally, freeze, outcomes, paired, read_plan, replayed, seeds_for, total_of, type Outcome,
} from './trials'
import { exploration, flag, number_after, word_after } from './world/options'
import { plan_make, run } from './world/run'
import { differences, traced, type Difference, type Trace } from './world/trace'
import type { World } from './world/world'
import { packs_of, texts_make, type Packs, type Texts } from './yink/install'
import {
  met_as_given, of_two, unlike_bugs, type Break, type Marked,
} from './yink/instrument'
import { broken, met, reached, reached_size } from './yink/pack'

const what = process.argv[2]
const seeds_known = 60
const plan_out = word_after('plan-out')
const sites_from = word_after('sites-from')
const plan = supplied_plan()
const steps_count = plan?.steps ?? number_after('steps') ?? 80
const count = plan?.choices.length ?? number_after('count') ?? 200
const workers_count = number_after('workers') ?? 4
const from = plan?.from ?? number_after('from') ?? 1
const tries_max = number_after('tries') ?? 12
const only = word_after('only') ?? 'src/'
const work_ms_max = 90_000

function supplied_plan() {
  const file = sites_from ?? word_after('plan-in')
  if (file === null && plan_out === null) return null
  if (what !== 'breaks' || flag('worker') || file === '' || plan_out === '') {
    throw new Error('Mutation plans need the breaks command and a file name.')
  }
  if (file === null) return null
  if (sites_from !== null && (flag('plan-in') || !flag('tries'))) {
    throw new Error('Use --sites-from with --tries and without --plan-in.')
  }
  if (['steps', 'from', 'count', 'only', 'rare'].some(flag) ||
      (sites_from === null && (flag('plan-out') || flag('tries')))) {
    throw new Error('The saved plan already chooses the places, steps and runs.')
  }
  return read_plan(readFileSync(file, 'utf8'), seeds_known)
}

// Yink with what counts and breaks it, as one process makes it for all: a number means the same
// statement in each of them.
type Given = { readonly texts: Texts; readonly statements: number; readonly breaks: number }
type Changed = { readonly marks: Marked; readonly given: Given }

async function changed(breaking: boolean): Promise<Changed> {
  const marks = await statements_marked(breaking)
  const texts = await texts_make(undefined, marks.instrument)
  const { statements: { length: statements }, breaks: { length: breaks } } = marks
  return { marks, given: { texts, statements, breaks } }
}

async function packs_given(): Promise<Packs> {
  const { texts, statements, breaks } = given<Given>()
  reached_size(statements, breaks)
  return packs_of(texts)
}

function numbers_in(
  counts: Uint32Array | Uint8Array, wanted = (times: number) => times > 0,
): number[] {
  const numbers: number[] = []
  counts.forEach((times, number) => wanted(times) && numbers.push(number))
  return numbers
}

const run_one = (packs: Packs, seed: number, watch?: (world: World) => void) =>
  run(packs, kits_all, seed, plan_make(seed, kits_all, steps_count), watch)

// Reach.

async function reach_worker(): Promise<void> {
  const packs = await packs_given()
  await pieces_do(async (seed: number) => {
    reached.fill(0)
    await run_one(packs, seed)
    return numbers_in(reached)
  })
}

async function reach(): Promise<void> {
  const { marks, given } = await changed(false)
  const hits = new Uint32Array(given.statements)
  const lost: number[] = []
  const seeds = Array.from({ length: count }, (_, at) => from + at)
  await share_out<number, number[]>({
    file: import.meta.path, args: ['reach', '--worker', '--steps', String(steps_count),
      ...exploration],
    pieces: seeds, count: workers_count, work_ms_max, given,
    told: (seed, told) => {
      if (told === null) lost.push(seed)
      told?.forEach((number) => hits[number]! += 1)
    },
  })
  const files = new Map<string, { all: number; hit: number; lines: number[] }>()
  for (const number of in_order(marks.statements)) {
    const { file, line } = marks.statements[number]!
    const one = files.get(file) ?? { all: 0, hit: 0, lines: [] }
    files.set(file, one)
    one.all += 1
    if (hits[number]! > 0) one.hit += 1
    else one.lines.push(line)
  }
  const rows = [...files].sort(([, a], [, b]) => b.all - b.hit - (a.all - a.hit))
  const [all, hit] = rows.reduce(([a, h], [, one]) => [a + one.all, h + one.hit], [0, 0])
  for (const [file, one] of rows.slice(0, number_after('files') ?? 60)) {
    const lines = flag('lines') ? ` ${one.lines.join(' ')}` : ''
    console.log(`${String(one.hit).padStart(5)} of ${String(one.all).padStart(5)}  ${file}${lines}`)
  }
  const ended = count - lost.length
  console.log(`\n${hit} of ${all} statements reached by ${ended} runs, in ${files.size} files.`)
  if (lost.length > 0) console.log(`Not counted, as they did not end: ${lost.join(' ')}`)
}

// Breaks.

// What a run reaches in Yink as it is, where breaking it would have mattered, what the run finds,
// what comes of it, and how long the processor worked at it.
type Seen = {
  readonly statements: number[]
  readonly met: number[]
  // Those of `met` that mattered only as what was shown, given on or kept.
  readonly given: number[]
  readonly keys: string[]
  readonly trace: Trace
  readonly work_ms: number
}
// One break to try, in runs in which it matters. What those find anyway says nothing of it. `did`
// is what went otherwise in those tried before.
type Trial = {
  readonly at: number
  readonly seeds: readonly { readonly seed: number; readonly trace: Trace }[]
  readonly keys: readonly string[]
  readonly did: readonly Difference[]
  readonly unfinished?: boolean
}
// What came of it: what the run with this seed said, or null when none noticed anything. Then
// `did` tells where something went otherwise all the same, and `left` which runs another process
// has to try, as this one has taken much memory.
type Tried = {
  readonly at: number
  readonly noticed: string | null
  readonly seed: number
  readonly did: readonly Difference[]
  readonly left: Trial['seeds']
  readonly unfinished?: boolean
}

const args_all = ['--worker', '--steps', String(steps_count), ...exploration,
  ...flag('missed') ? ['--missed'] : []]

// `shaken`: how often chance was asked once more before the run, so that all its messages take
// other times and it goes another course, with the same steps.
async function run_traced(packs: Packs, seed: number, shaken = 0) {
  let trace: (() => Trace) | null = null
  const { findings } = await run_one(packs, seed, (world) => {
    trace = traced(world, shaken === 0 && flag('missed'))
    for (let count = 0; count < shaken; count += 1) world.network.prng.fraction()
  })
  return { findings, trace: trace!() as Trace }
}

async function look_worker(): Promise<void> {
  const packs = await packs_given()
  await pieces_do(async (seed: number): Promise<Seen> => {
    reached.fill(0)
    met.fill(0)
    const before = process.cpuUsage()
    const { findings, trace } = await run_traced(packs, seed)
    const { user, system } = process.cpuUsage(before)
    return {
      statements: numbers_in(reached), met: numbers_in(met), trace,
      given: numbers_in(met, (how) => how === met_as_given),
      keys: findings.map(({ key }) => key), work_ms: (user + system) / 1000,
    }
  })
}

// Whether the break is what was noticed. It also sends a run on another course, and there it may
// meet something that has nothing to do with it. That comes seldom, and it goes with the course.
const courses = [1, 2, 3]
async function comes_of_it(packs: Packs, at: number, seed: number, key: string, part: () => void) {
  const found = async (broken_at: number) => {
    let count = 0
    for (const shaken of courses) {
      part()
      broken[0] = broken_at
      const { findings } = await run_traced(packs, seed, shaken)
      broken[0] = -1
      if (findings.some((one) => one.check === 'the simulation itself')) return null
      if (findings.some((one) => one.key === key &&
          (broken_at === -1 || one.known === null))) count += 1
    }
    return count
  }
  const changed = await found(at)
  if (changed === null || changed === 0) return changed === null ? null : false
  const control = await found(-1)
  return control === null ? null : control === 0
}

async function breaks_worker(): Promise<void> {
  const packs = await packs_given()
  await pieces_do(async (trial: Trial, part_begins): Promise<Tried> => {
    const { at, seeds, keys, did: before } = trial
    let unfinished = trial.unfinished ?? false
    const did = [...before]
    const chance: string[] = []
    const { seed: first } = seeds[0]!
    for (const [count, { seed, trace: whole }] of seeds.entries()) {
      if (count > 0 && process.memoryUsage.rss() > memory_last) {
        return {
          at,
          noticed: null,
          seed: first,
          did,
          unfinished,
          left: seeds.slice(count),
        }
      }
      part_begins()
      broken[0] = at
      const { findings, trace } = await run_traced(packs, seed)
      broken[0] = -1
      for (const { key, known, words, check } of findings) {
        if (known !== null || keys.includes(key) || chance.includes(key)) continue
        if (check === 'the simulation itself') {
          unfinished = true
          continue
        }
        const confirmed = await comes_of_it(packs, at, seed, key, part_begins)
        if (confirmed === null) unfinished = true
        if (confirmed) {
          return { at, noticed: words, seed, did: [], left: [] }
        }
        chance.push(key)
      }
      differences(did, seed, whole, trace)
    }
    return { at, noticed: null, seed: did[0]?.seed ?? first, did, unfinished, left: [] }
  })
}

// What the first runs reach, and in which of them each break matters.
type Look = {
  readonly reached: ReadonlySet<number>
  readonly met: ReadonlyMap<number, readonly number[]>
  // The runs of `met` in which it did only as what was shown, given on or kept.
  readonly given: ReadonlyMap<number, ReadonlySet<number>>
  readonly runs: ReadonlyMap<number, { readonly trace: Trace; readonly work_ms: number }>
  readonly keys: readonly string[]
}

async function looked({ given }: Changed, seeds_count: number): Promise<Look> {
  const statements = new Set<number>()
  const matters = new Map<number, number[]>()
  const as_given = new Map<number, Set<number>>()
  const runs = new Map<number, { trace: Trace; work_ms: number }>()
  const keys = new Set<string>()
  await share_out<number, Seen>({
    file: import.meta.path, args: ['look', ...args_all], count: workers_count, work_ms_max, given,
    pieces: Array.from({ length: seeds_count }, (_, at) => from + at),
    told: (seed, told) => {
      if (told === null) return
      runs.set(seed, told)
      for (const key of told.keys) keys.add(key)
      for (const at of told.statements) statements.add(at)
      for (const at of told.met) matters.set(at, [...matters.get(at) ?? [], seed])
      for (const at of told.given) as_given.set(at, (as_given.get(at) ?? new Set()).add(seed))
    },
  })
  return { reached: statements, met: matters, given: as_given, runs, keys: [...keys] }
}

// The breaks in what some run reaches. Files are packed in any order, and what is chosen is to be
// the same each time.
const reachable_in = ({ marks }: Changed, look: Look): number[] =>
  in_order(marks.breaks).filter((at) => {
    const { file, statement } = marks.breaks[at]!
    return look.reached.has(statement) && file.startsWith(only) &&
      (!flag('rare') || like_a_bug(marks, look, at))
  })

function like_a_bug({ breaks }: Marked, { met }: Look, at: number): boolean {
  const { kind } = breaks[at]!
  if (unlike_bugs.has(kind)) return false
  const beside = kind in of_two ? of_two[kind as keyof typeof of_two] : null
  if (beside === null) return true
  const [own, other] = [at, at + beside].map((one) => met.get(one)?.length ?? 0)
  return own! < other! || (own === other && beside > 0)
}

// Which breaks to try, chosen by chance among all in what some run reaches, each with runs in which
// it matters. The usual search favours fast runs. A paired experiment ignores CPU timing.
function trials_made(
  look: Look,
  reachable: readonly number[],
  marks: Marked,
  saved: ReturnType<typeof replayed> | null,
): Trial[] {
  if (saved !== null || plan_out !== null || flag('paired')) {
    const redraw = saved !== null && sites_from !== null
    const trial = redraw ? seeds_for(saved.map(({ at }) => at), look.met, from, tries_max)
      : saved ?? paired(reachable, look.met, from, count, tries_max)
    const sample =
      (redraw ? null : plan) ??
      freeze(
        marks.breaks,
        in_order(marks.breaks),
        trial,
        marks.source_id(),
        from,
        steps_count,
        seeds_known,
      )
    if (plan_out !== null) writeFileSync(plan_out, JSON.stringify(sample), { flag: 'wx' })
    console.log(`Sample ${sample.id} of ${trial.length} distinct breaks.`)
    if (redraw) {
      console.log(`Sites from ${plan!.id}, up to ${tries_max} activating seeds per site.`)
    } else if (saved !== null) {
      const lost = saved.reduce(
        (n, { at, seeds }) => n + seeds.filter((seed) => !look.met.get(at)?.includes(seed)).length,
        0,
      )
      console.log(`${lost} saved seed and break pairs no longer activated. Trying them all.`)
    }
    return trial.map(({ at, seeds }) => ({
      at,
      seeds: seeds.map((seed) => ({ seed, trace: look.runs.get(seed)!.trace })),
      keys: look.keys,
      did: [],
    }))
  }
  return Array.from({ length: count }, (_, piece) => {
    const prng = prng_named(from + piece, 'break')
    const at = reachable[prng.below(reachable.length)]!
    const seeds = [...(look.met.get(at) ?? [])]
      .sort((a, b) => a - b)
      .map((seed) => ({ seed, by: prng.fraction() ** look.runs.get(seed)!.work_ms }))
      .sort((a, b) => b.by - a.by)
      .slice(0, tries_max)
      .map(({ seed }) => ({ seed, trace: look.runs.get(seed)!.trace }))
    return { at, seeds, keys: look.keys, did: [] }
  })
}

// What became of one break, and of all of a kind. `unmet`: in no run did it matter. `idle`: it did,
// but nothing that Yink told, showed or kept was another for it.
const outcome_words = {
  noticed: 'noticed', missed: 'missed though something went otherwise',
  idle: 'of no effect in the runs tried', unmet: 'in no run in a situation where it matters',
  unfinished: 'unfinished or failed in the simulation itself',
} as const

class Tally {
  private readonly kinds = new Map<string, Record<Outcome, number>>()

  constructor(private readonly breaks: readonly Break[], private readonly given: Look['given']) {}

  told(at: number, outcome: Outcome, seed: number | null, words: string): void {
    const { file, line, kind, text } = this.breaks[at]!
    const one = this.kinds.get(kind) ?? empty_tally()
    this.kinds.set(kind, one)
    one[outcome] += 1
    if (!flag(outcome === 'noticed' ? 'noticed' : 'missed')) return
    const how = seed !== null && this.given.get(at)?.has(seed) === true ? ' [given]' : ''
    const place = `${file}:${line} ${kind}: ${text}${seed === null ? '' : ` (${seed})`}${how}`
    console.log(`${outcome.padEnd(7)} ${place}${words === '' ? '' : `\n        ${words}`}`)
  }

  end(): void {
    const all = total_of(this.kinds.values(), count)
    const sum = (one: Record<Outcome, number>) =>
      outcomes.reduce((total, outcome) => total + one[outcome], 0)
    for (const [kind, one] of this.kinds) {
      console.log(`${one.noticed} of ${sum(one)}  ${kind}`)
    }
    console.log(`\n${all.noticed} of ${count} breaks noticed. Of the others:`)
    for (const one of outcomes.slice(1)) console.log(`${all[one]} ${outcome_words[one]}`)
    console.log(`${all.unstarted} not completed before the time limit`)
  }
}

async function breaks(): Promise<void> {
  if (tries_max < 1 || count < 1) throw new Error('Need at least one break and one run.')
  const made = await changed(true)
  const { marks } = made
  const saved = plan && replayed(plan, marks.breaks, in_order(marks.breaks), marks.source_id())
  const look = await looked(made, seeds_known)
  if (look.runs.size !== seeds_known) throw new Error('Incomplete baseline for the breaks.')
  const reachable = reachable_in(made, look)
  if (reachable.length === 0 && !saved) throw new Error(`Nothing to break in ${only}.`)
  console.log(`${reachable.length} places to break in ${only}, in ${look.runs.size} runs. In ${
    reachable.filter((at) => look.met.has(at)).length} of them it matters in one of these runs.`)
  const until = Date.now() + (number_after('seconds') ?? 24 * 3600) * 1000
  const tally = new Tally(made.marks.breaks, look.given)
  let trials = trials_made(look, reachable, marks, saved)
  for (const { at } of trials.filter(({ seeds }) => seeds.length === 0)) {
    tally.told(at, 'unmet', null, '')
  }
  trials = trials.filter(({ seeds }) => seeds.length > 0)
  while (trials.length > 0) {
    const next: Trial[] = []
    const pieces = function* () {
      for (const trial of trials) if (Date.now() < until) yield trial
    }
    await share_out<Trial, Tried>({
      file: import.meta.path, args: ['breaks', ...args_all], count: workers_count, work_ms_max,
      given: made.given, pieces: pieces(),
      told: (trial, told, printed) => {
        const { at } = trial
        if (told === null) {
          return tally.told(at, 'unfinished', null, `A run did not end. ${printed.trim()}`)
        }
        const { noticed, seed, did, left } = told
        if (noticed !== null) return tally.told(at, 'noticed', seed, noticed.slice(0, 160))
        if (left.length > 0) {
          return void next.push({ ...trial, seeds: left, did, unfinished: !!told.unfinished })
        }
        if (told.unfinished) return tally.told(at, 'unfinished', seed, 'The simulation failed.')
        if (did.length === 0) return tally.told(at, 'idle', seed, '')
        const where = did.map(({ part, seed: run, before_step }) => {
          const when = before_step === null ? 'at the end' : `before step ${before_step}`
          return `${part} in seed ${run} ${when}`
        })
        tally.told(at, 'missed', seed, `otherwise: ${where.join(', ')}`)
      },
    })
    trials = next
  }
  tally.end()
}

// Where breaking Yink matters.

async function met_all(): Promise<void> {
  const made = await changed(true)
  const look = await looked(made, count)
  const { marks } = made
  const files = new Map<string, { all: number; unmet: Break[] }>()
  const kinds = new Map<string, { all: number; met: number }>()
  for (const at of reachable_in(made, look)) {
    const one = marks.breaks[at]!
    const file = files.get(one.file) ?? { all: 0, unmet: [] }
    const kind = kinds.get(one.kind) ?? { all: 0, met: 0 }
    files.set(one.file, file)
    kinds.set(one.kind, kind)
    file.all += 1
    kind.all += 1
    if (look.met.has(at)) kind.met += 1
    else file.unmet.push(one)
  }
  const rows = [...files].sort(([, a], [, b]) => b.unmet.length - a.unmet.length)
  for (const [file, { all, unmet }] of rows.slice(0, number_after('files') ?? 60)) {
    if (unmet.length === 0) break
    console.log(`${String(unmet.length).padStart(5)} of ${String(all).padStart(5)}  ${file}`)
    if (!flag('lines')) continue
    for (const { line, kind, text } of unmet) console.log(`          ${line} ${kind}: ${text}`)
  }
  for (const [kind, { all, met }] of kinds) console.log(`${met} of ${all}  ${kind}`)
  const [all, met] = [...kinds.values()].reduce(([a, m], one) => [a + one.all, m + one.met], [0, 0])
  console.log(`\nBreaking it matters in ${met} of ${all} places, in one of ${look.runs.size} runs.`)
  const only_given = reachable_in(made, look).filter((at) =>
    look.met.get(at)?.every((seed) => look.given.get(at)?.has(seed) === true) === true)
  console.log(`In ${only_given.length} of them only as what is shown, given on or kept.`)
}

if (what === 'reach') await (flag('worker') ? reach_worker() : reach())
else if (what === 'look') await look_worker()
else if (what === 'breaks') await (flag('worker') ? breaks_worker() : breaks())
else if (what === 'met') await met_all()
else console.log('Say what to measure: reach, breaks or met.')
process.exit(0)
