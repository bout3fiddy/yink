// Which parts of Yink's page no run ever showed.
//
//   bun src/simulation/steps/screens/coverage.ts --count 60
//
// Yink's own source is the list: each part of a page is a function whose name begins with a capital
// letter, in src/client. A new part that no step comes to is named here, until a step does or a
// reason why none can is written below.

import fs from 'node:fs'
import path from 'node:path'

import { given, pieces_do, share_out } from '../../processes'
import { flag, number_after } from '../../world/options'
import { plan_make, run } from '../../world/run'
import { packs_of, texts_make, type Texts } from '../../yink/install'
import { marked } from '../../yink/instrument'
import { reached, reached_size, root } from '../../yink/pack'
import { kits_all } from '../all'
import { screens_kit } from './index'

// Parts no run can show, by file and name, each with the reason.
export const unshowable: readonly (readonly [RegExp, string])[] = [
  [/^undo_log_panel\.tsx /, 'only for whoever types `#undo-log` after the address by hand'],
]

type Part = { readonly file: string; readonly name: string; readonly line: number }

const part_start = /^(?:export )?(?:default )?(?:async )?(?:function|const|class) ([A-Za-z_]\w*)/

// Each function a file has at its outermost level, in order.
function parts_of(file: string): Part[] {
  return fs.readFileSync(path.join(root, file), 'utf8').split('\n').flatMap((line, at) => {
    const name = part_start.exec(line)?.[1]
    return name === undefined ? [] : [{ file, name, line: at + 1 }]
  })
}

const marks = marked(false, (file) => file.startsWith('src/client/'))
const kits = [...kits_all.filter((kit) => kit !== screens_kit), { ...screens_kit, share: 1 }]
const steps_count = number_after('steps') ?? 80

type Given = { readonly texts: Texts; readonly count: number }

async function worker(): Promise<void> {
  const { texts, count } = given<Given>()
  const packs = await packs_of(texts)
  reached_size(count, 1)
  await pieces_do(async (seed: number) => {
    reached.fill(0)
    await run(packs, kits, seed, plan_make(seed, kits, steps_count))
    return [...reached.keys()].filter((number) => reached[number]! > 0)
  })
}

// The parts of the page that have a statement, and how many of `seeds` showed each.
async function parts_shown(seeds: readonly number[]): Promise<Map<Part, number>> {
  const texts = await texts_make(undefined, marks.instrument)
  const files = new Map<string, Part[]>()
  const owners = marks.statements.map(({ file, line }, number) => {
    if (number === 0) return undefined
    const parts = files.get(file) ?? parts_of(file)
    files.set(file, parts)
    return parts.filter((part) => part.line <= line).at(-1)
  })
  const shown = new Map<Part, number>()
  for (const part of owners) {
    if (part === undefined || !part.file.endsWith('x')) continue
    if (/^[A-Z]/.test(part.name)) shown.set(part, 0)
  }
  await share_out<number, number[]>({
    file: import.meta.path, args: ['--worker', '--steps', String(steps_count)], pieces: seeds,
    count: number_after('workers') ?? 1, work_ms_max: 60_000,
    given: { texts, count: marks.statements.length } satisfies Given,
    told: (_, told) => {
      const here = new Set(told?.map((at) => owners[at]))
      for (const part of here) {
        if (part !== undefined && shown.has(part)) shown.set(part, shown.get(part)! + 1)
      }
    },
  })
  return shown
}

export async function parts_missed(seeds: readonly number[]): Promise<string[]> {
  const shown = await parts_shown(seeds)
  const missed = [...shown].filter(([, count]) => count === 0)
    .map(([{ file, name }]) => `${file.slice('src/client/'.length)} ${name}`)
    .filter((part) => !unshowable.some(([pattern]) => pattern.test(part)))
  console.log(`${[...shown.values()].filter((count) => count > 0).length} of ${shown.size} parts ` +
    `of the page were shown by ${seeds.length} runs.`)
  return missed
}

if (import.meta.main) {
  if (flag('worker')) await worker()
  else {
    const [from, count] = [number_after('from') ?? 1, number_after('count') ?? 60]
    const seeds = Array.from({ length: count }, (_, at) => from + at)
    for (const part of await parts_missed(seeds)) console.log(`not shown: ${part}`)
  }
  process.exit(0)
}
