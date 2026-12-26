// The numbers Yink's own source calls a limit, whatever each is for, and how many letters its
// patterns allow. They are read from the source as it stands: nothing about any one is written
// down here.

import fs from 'node:fs'
import path from 'node:path'
import { root } from '../../yink/version'

const folders = ['shared', 'server', 'cli', 'relay', 'runtime'] as const
const given = /\b([a-z]\w*)(?:: number)?(?: = |: )([\w.+*/(][\w.+*/(), -]*)$/
const is_limit = /(^|_)(max|min|limit|limits)(_|$)/
const counted = /\{(\d*),(\d+)\}/g
// A number may be compared with as it stands, without a name, or a limit and a little more, or what
// is no limit by its name.
const compared = / ([<>]=?) (\d[\d_]*)\b(?![\w.])/g
const and_more = / [<>]=? ([a-z]\w* [+-] \d+)\b(?![\w.])/g
const below = / < ([a-z]\w*_in_\w+)\b(?![\w.(])/g
// Or it is given to what holds a value within bounds: then the value has its name.
const bounded = /\bbounded\(([\w.]+), (\d[\d_]*)\)/g
// Only sums of numbers and of names are worked out.
const sum = /^[\d_.xa-f\s()+*/,-]*$/
const passes_max = 6
const [pattern, comparison] = ['a pattern', 'a comparison']
export const nameless: ReadonlySet<string> = new Set([pattern, comparison])

type Sum = { readonly name: string; readonly file: string; readonly words: string }

function sources(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((one) =>
    one.isDirectory() ? sources(path.join(folder, one.name))
      : /^\w+\.ts$/.test(one.name) ? [path.join(folder, one.name)] : [])
}

function worked_out({ words, file }: Sum, known: ReadonlyMap<string, number>): number | null {
  let whole = true
  const text = words.replace(/Math\.(ceil|floor|max|min|round)/g, (_, name: string) => `#${name}#`)
    .replace(/(?<![\w#.])[a-z]\w*/g, (name) => {
      const value = known.get(`${file} ${name}`) ?? known.get(name)
      if (value === undefined) whole = false
      return String(value)
    })
  if (!whole || !/\d/.test(text) || !sum.test(text.replace(/#\w+#/g, ''))) return null
  try {
    const value: unknown = Function(`return (${text.replace(/#(\w+)#/g, 'Math.$1')})`)()
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

type Limits = ReadonlyMap<number, ReadonlySet<string>>

function limits_read(): Limits {
  const sums: Sum[] = []
  const mores: Sum[] = []
  const belows: Sum[] = []
  const found = new Map<number, Set<string>>()
  const add = (value: number, name: string) =>
    found.set(value, (found.get(value) ?? new Set()).add(name))
  for (const folder of folders) {
    for (const file of sources(path.join(root, 'src', folder)).sort()) {
      const text = fs.readFileSync(file, 'utf8')
      for (const line of text.split('\n')) {
        const [, name = '', words] = given.exec(line.replace(/ \/\/.*/, '')) ?? []
        if (words !== undefined) sums.push({ name, file, words: words.replace(/,$/, '') })
      }
      for (const [, , most] of text.matchAll(counted)) {
        // The letter before it often has a pattern of its own.
        for (const value of [Number(most), Number(most) + 1]) add(value, pattern)
      }
      for (const [, words] of text.matchAll(and_more)) {
        mores.push({ name: words!, file, words: words! })
      }
      for (const [, name] of text.matchAll(below)) {
        belows.push({ name: name!, file, words: `${name} - 1` })
      }
      for (const [, name, most] of text.matchAll(bounded)) {
        add(Number(most!.replaceAll('_', '')), name!)
      }
      for (const [, sign, number] of text.matchAll(compared)) {
        const value = Number(number!.replaceAll('_', ''))
        const at_most = sign === '<' || sign === '>=' ? value - 1 : value
        if (at_most > 1) add(at_most, comparison)
      }
    }
  }
  const known = new Map<string, number>()
  let left = sums
  for (let pass = 0; pass < passes_max && left.length > 0; pass += 1) {
    left = left.filter((one) => {
      const value = worked_out(one, known)
      if (value === null) return true
      known.set(`${one.file} ${one.name}`, value)
      if (!known.has(one.name)) known.set(one.name, value)
      if (is_limit.test(one.name)) add(value, one.name)
      return false
    })
  }
  for (const one of mores) {
    const value = is_limit.test(one.name.split(' ')[0]!) ? worked_out(one, known) : null
    if (value !== null && value > 1) add(value, one.name)
  }
  for (const one of belows) {
    const value = worked_out(one, known)
    if (value !== null && value > 1) add(value, one.name)
  }
  return found
}

let read: Limits | null = null
// Each with the names it has.
export const limits_named = (): Limits => read ??= limits_read()
