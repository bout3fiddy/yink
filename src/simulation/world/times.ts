// How long things take, wait or last, as Yink's own source names it, whatever each is for. Just
// after so long something else begins, so what is done next in a run is now and then done then.

import fs from 'node:fs'
import path from 'node:path'
import { root } from '../yink/version'

const folders = ['shared', 'server', 'client', 'cli', 'relay', 'names']
const named = /^(?:export )?const \w+_ms(?:_max|_min)? = ([\d_]+(?: \* [\d_]+)*)$/gm

function times_read(): number[] {
  const found = folders.flatMap((folder) => {
    const at = path.join(root, 'src', folder)
    return fs.readdirSync(at).filter((name) => /^\w+\.tsx?$/.test(name)).sort()
      .flatMap((name) => [...fs.readFileSync(path.join(at, name), 'utf8').matchAll(named)])
  })
  const all = found.map(([, words = '']) => words.split('*').reduce((product, one) =>
    product * Number(one.replaceAll('_', '')), 1))
  return [...new Set(all)].filter((one) => one > 0).sort((a, b) => a - b)
}

export const times_ms: readonly number[] = times_read()
