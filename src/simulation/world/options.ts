import { assert } from '../../shared/assert'

export const flag = (name: string): boolean => process.argv.includes(`--${name}`)

export function word_after(name: string): string | null {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? null : process.argv[at + 1] ?? ''
}

export function number_after(name: string): number | null {
  const word = word_after(name)
  if (word === null) return null
  const value = Number(word)
  assert(Number.isSafeInteger(value) && value >= 0, `--${name} is followed by a number`)
  return value
}

export function numbers_after(name: string): number[] | null {
  const word = word_after(name)
  if (word === null) return null
  const values = word.split(',').map(Number)
  assert(values.every((value) => Number.isSafeInteger(value) && value >= 0),
    `--${name} is followed by numbers`)
  return values
}

export const steps_default = 80

export function replay(seed: number, steps: number): string {
  const more = steps === steps_default ? '' : ` --steps ${steps}`
  return `bun src/simulation/main.ts --seed ${seed}${more}`
}
