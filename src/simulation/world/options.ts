// Words after a command.

import { assert } from '../../shared/assert'

export const flag = (name: string): boolean => process.argv.includes(`--${name}`)

// Keep the generator the same in worker processes and in printed replay commands.
export const exploration = flag('explore') ? ['--explore'] : []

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

// Several, with commas between them.
export function numbers_after(name: string): number[] | null {
  const word = word_after(name)
  if (word === null) return null
  const values = word.split(',').map(Number)
  assert(values.every((value) => Number.isSafeInteger(value) && value >= 0),
    `--${name} is followed by numbers`)
  return values
}

// How many steps a run has when nothing is said.
export const steps_default = 80

// The command that makes one run again.
export function replay(seed: number, steps: number): string {
  const more = steps === steps_default ? '' : ` --steps ${steps}`
  return `bun src/simulation/main.ts --seed ${seed}${more}`
}
