import { strict as assert } from 'node:assert'

// Each source keeps its own order. At every step, take the next event from
// each source in turn. Never yield in the middle of a schedule on our own.
function* interleave<T>(sources: T[][]): Generator<T[]> {
  if (!sources.some(source => source.length)) {
    yield []
    return
  }
  for (const [at, source] of sources.entries()) {
    if (source.length === 0) continue
    const rest = sources.slice()
    rest[at] = source.slice(1)
    for (const tail of interleave(rest)) yield [source[0]!, ...tail]
  }
}

export async function explore<T extends string | number>(
  name: string,
  count: number,
  sources: T[][],
  run: (steps: T[]) => void | Promise<void>,
) {
  assert(sources.flat().length <= 7, 'keep exhaustive searches small')
  let seen = 0
  for (const steps of interleave(sources)) {
    try {
      await run(steps)
    } catch (cause) {
      throw new Error([name, ...steps].join(' → '), { cause })
    }
    seen++
  }
  assert.equal(seen, count, name)
}
