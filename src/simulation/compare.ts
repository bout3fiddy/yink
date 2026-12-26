// Review a source change on the same simulated computers. This never votes in the gate.
//   bun src/simulation/compare.ts --base main --seed 10
//   bun src/simulation/compare.ts --base HEAD --from 1 --count 10 --workers 2
// Both sides use today's simulation, dependencies, assets, version and old releases. Only the
// existing TypeScript product files packed into Yink are replaced. Use a trusted local revision.

import { execFileSync } from 'node:child_process'
import { given, pieces_do, share_out } from './processes'
import { kits_all } from './steps/all'
import { observe, type Observed } from './world/observed'
import { exploration, flag, number_after, steps_default, word_after } from './world/options'
import { plan_make, run } from './world/run'
import { packs_of, texts_make, type Packs, type Texts } from './yink/install'
import { git, root } from './yink/version'

type Pair = { before: Texts; now: Texts }
type Result = { changes: string[] } | { failed: string }

const source = (file: string) => file.startsWith('src/') && !file.startsWith('src/simulation/') &&
  /\.tsx?$/.test(file)

// Avoid silently comparing a mixture of two products. An overlay can replace a file's contents,
// but import resolution is still from disk. A renamed or missing source file needs a full checkout.
export function replaced(diff: string, extra: string): string[] {
  const changed: string[] = []
  for (const file of extra.split('\0')) {
    if (source(file)) throw new Error(`Cannot compare untracked product file ${file}.`)
  }
  const pairs = diff.split('\0')
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const file = pairs[i + 1]!
    if (!source(file)) continue
    if (pairs[i] !== 'M') throw new Error(`Cannot compare added, removed or moved file ${file}.`)
    changed.push(file)
  }
  return changed
}

function before_sources() {
  const base = word_after('base')
  if (!base) throw new Error('Specify --base and a local Git revision.')
  const revision = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`)
  if (!revision) throw new Error(`Cannot resolve ${base} to a commit.`)
  const diff = git('diff', '--name-status', '--no-renames', '-z', revision, '--', 'src')
  const extra = git('ls-files', '-z', '--others', '--exclude-standard', '--', 'src')
  if (diff === null || extra === null || git('rev-parse', '--show-toplevel') !== root) {
    throw new Error('Run this in a Git checkout of Yink.')
  }
  const files = replaced(diff, extra)
  console.log(`Comparing ${revision} with this checkout, ${files.length} changed TypeScript files.`)
  console.log('Both use this simulation, release history, dependencies and assets.')
  return new Map(files.map((file) => [file, execFileSync('git', [
    'cat-file', 'blob', `${revision}:${file}`,
  ], { cwd: root, encoding: 'utf8' })]))
}

async function worker() {
  const pair = given<Pair>()
  const before = await packs_of(pair.before)
  const now = await packs_of(pair.now)
  const steps = number_after('steps') ?? steps_default
  await pieces_do<number, Result>(async (seed, part_begins) => {
    const plan = plan_make(seed, kits_all, steps)
    const collect = async (packs: Packs) => {
      let end!: () => Observed
      const { findings } = await run(packs, kits_all, seed, plan, (world) => {
        end = observe(world)
      })
      if (findings.some((one) => one.check === 'the simulation itself')) return null
      return end()
    }
    const old = await collect(before)
    if (!old) return { failed: 'simulation failed on the base' }
    part_begins()
    const current = await collect(now)
    if (!current) return { failed: 'simulation failed on the checkout' }
    return { changes: old.changes(current) }
  })
}

async function compare() {
  const seed = number_after('seed')
  if (seed !== null && (flag('from') || flag('count'))) {
    throw new Error('Give one seed or a range of seeds.')
  }
  const from = seed ?? number_after('from') ?? 1
  const count = number_after('count') ?? 1
  if (count < 1 || !Number.isSafeInteger(from + count)) throw new Error('Invalid seed range.')
  const steps = number_after('steps') ?? steps_default
  const overlay = before_sources()
  const unused = new Set(overlay.keys())
  const before = await texts_make(overlay, (file, text) => {
    unused.delete(file)
    return text
  })
  for (const file of unused) console.warn(`Not packed on the base side: ${file}`)
  const now = await texts_make()
  const results = new Map<number, Result>()
  const seeds = Array.from({ length: count }, (_, index) => from + index)
  await share_out<number, Result>({
    file: import.meta.path, args: ['--worker', '--steps', String(steps), ...exploration],
    pieces: seeds, count: Math.min(count, number_after('workers') ?? 1), work_ms_max: 90_000,
    given: { before, now } satisfies Pair,
    told: (seed, result) => results.set(seed, result ?? { failed: 'worker did not finish' }),
  })
  let different = 0
  let failed = 0
  for (const seed of seeds) {
    const result = results.get(seed)
    if (!result || 'failed' in result) {
      console.error(`Seed ${seed}: ${result?.failed ?? 'no result'}.`)
      failed++
    } else if (result.changes.length) {
      console.log(`Seed ${seed}: ${result.changes.join(', ')}.`)
      different++
    }
  }
  console.log(`${different} of ${count} seeds differed, ${failed} unfinished.`)
  console.log('Review API replies, page snapshots and saved files. A difference may be intended.')
  if (failed) process.exitCode = 1
}

if (import.meta.main) await (flag('worker') ? worker() : compare())
