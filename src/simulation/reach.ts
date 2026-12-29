import { assert } from '../shared/assert'
import type { Line, Marked } from './yink/instrument'
import { reached } from './yink/pack'

export type Share = {
  readonly count: number
  readonly steps: number
  readonly found: readonly FoundIn[]
  readonly not_simulated: readonly string[]
  readonly releases_old: readonly string[]
  readonly source: string
  readonly statements: number
  readonly reached: string
  readonly runs?: readonly Tried[]
}
export type Tried = {
  readonly seed: number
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

export async function statements_marked(breaking: boolean): Promise<Marked> {
  const { marked } = await import('./yink/instrument')
  return marked(breaking, (file) =>
    file.startsWith('src/') && !file.startsWith('src/simulation/'))
}

export function in_order(marks: readonly Line[]): number[] {
  const by_file = (a: number, b: number) => {
    const [one, other] = [marks[a]!.file, marks[b]!.file]
    if (one === other) return a - b
    return one < other ? -1 : 1
  }
  return marks.map((_, at) => at).slice(1).sort(by_file)
}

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
