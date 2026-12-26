// Which statements of Yink the runs reached, written so that several computers can each make some
// of the runs, and their files are put together afterwards (gate.ts).

import { assert } from '../shared/assert'
import type { Compared } from './world/comparisons'
import type { Line, Marked } from './yink/instrument'
import { reached } from './yink/pack'

// What some of the runs came to, as one computer writes it.
export type Share = {
  readonly count: number
  readonly compared?: Compared
  readonly steps: number
  readonly found: readonly FoundIn[]
  readonly not_simulated: readonly string[]
  readonly releases_old: readonly string[]
  // A sum over all places that are counted: files with the same one count the same source.
  readonly source: string
  readonly statements: number
  // One bit for each statement, in the order of the files.
  readonly reached: string
  // What each run reached by itself, where that was asked for.
  readonly runs?: readonly Tried[]
}
export type Tried = {
  readonly seed: number
  // How long the processor worked on it.
  readonly work_ms: number
  readonly reached: string
}
export type FoundIn = {
  readonly check: string
  readonly key: string
  readonly words: string
  readonly known: string | null
  readonly seeds: readonly number[]
}

// The simulation's own files are packed with Yink's in one place, and are not Yink. What finds the
// statements is a whole compiler, which the processes that make the runs are spared.
export async function statements_marked(breaking: boolean): Promise<Marked> {
  const { marked } = await import('./yink/instrument')
  return marked(breaking, (file) =>
    file.startsWith('src/') && !file.startsWith('src/simulation/'))
}

// Files are packed in any order, and numbered so. Gives the numbers in the order of the files,
// which stays the same from one time to the next.
export function in_order(marks: readonly Line[]): number[] {
  const by_file = (a: number, b: number) => {
    const [one, other] = [marks[a]!.file, marks[b]!.file]
    if (one === other) return a - b
    return one < other ? -1 : 1
  }
  return marks.map((_, at) => at).slice(1).sort(by_file)
}

// Gives the statements reached since it was last called and never before, by number.
export function reached_first(): () => number[] {
  const told = new Set<number>()
  return () => {
    const numbers: number[] = []
    reached.forEach((times, number) => {
      if (times === 0 || told.has(number)) return
      told.add(number)
      numbers.push(number)
    })
    return numbers
  }
}

// The statements of these numbers, as bits in the order of the files.
export function reached_bits({ statements }: Marked, numbers: ReadonlySet<number>): string {
  const order = in_order(statements)
  const bits = new Uint8Array(Math.ceil(order.length / 8))
  order.forEach((number, at) => {
    if (numbers.has(number)) bits[at >> 3]! |= 1 << (at & 7)
  })
  return Buffer.from(bits).toString('base64')
}

export function reach_written(
  marks: Marked, numbers: ReadonlySet<number>,
): Pick<Share, 'source' | 'statements' | 'reached'> {
  const order = in_order(marks.statements)
  const places = order.map((number) => marks.statements[number]!)
    .map(({ file, line }) => `${file} ${line}`)
  assert(places.length > 0, 'there is something to reach')
  return {
    source: Bun.hash(places.join('\n')).toString(36), statements: order.length,
    reached: reached_bits(marks, numbers),
  }
}
