import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import {
  file_forced,
  file_text_read,
  folder_forced,
  folder_use,
  temporary_remove,
  temps_swept,
} from '../cli/context_files'
import { why_words } from '../shared/direct_why'
import type { Ended } from './direct'

export const tally_name = 'direct_tally.json'

export type Tally = Readonly<Record<Ended, number>>

const ends = ['opened', ...Object.keys(why_words)] as readonly Ended[]
const tally_bytes_max = 4096

export function tally_read(directory: string): Tally {
  assert(path.isAbsolute(directory), 'the tally is kept in the data directory')
  const folder = path.resolve(directory)
  let kept: Record<string, unknown> = {}
  try {
    folder_use([folder], (held) => {
      temps_swept(held, (base) => base === tally_name)
      const text = file_text_read(path.join(held, tally_name), tally_bytes_max)
      if (text !== null) {
        const read: unknown = JSON.parse(text)
        if (read !== null && typeof read === 'object' && !Array.isArray(read)) {
          kept = read as Record<string, unknown>
        }
      }
    })
  } catch {
  }
  const count = (end: Ended) => {
    const value = kept[end]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
  }
  const tally = Object.fromEntries(ends.map((end) => [end, count(end)])) as Tally
  assert(Object.keys(tally).length === ends.length, 'every end is counted')
  return tally
}

export function tally_keep(directory: string, log: (line: string) => void): (how: Ended) => void {
  assert(path.isAbsolute(directory), 'the tally is kept in the data directory')
  const folder = path.resolve(directory)
  const tally = { ...tally_read(folder) }
  return (how) => {
    assert(ends.includes(how), 'a meeting ends one of the ways known')
    tally[how] += 1
    try {
      folder_use([folder], (held) => {
        temps_swept(held, (base) => base === tally_name)
        const file = path.join(held, tally_name)
        const temporary = `${file}.${process.pid}.tmp`
        fs.rmSync(temporary, { force: true })
        try {
          fs.writeFileSync(temporary, `${JSON.stringify(tally, null, 2)}\n`, {
            flag: 'wx',
            mode: 0o600,
          })
          file_forced(temporary)
          fs.renameSync(temporary, file)
          folder_forced(held)
        } finally {
          temporary_remove(temporary)
        }
      })
    } catch (error) {
      log(`direct: the tally was not kept: ${(error as Error).message.slice(0, 120)}`)
    }
  }
}
