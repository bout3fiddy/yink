import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import {
  feature_names,
  feature_on,
  features_file_bytes_max,
  switched_parse,
  type Feature,
  type Switched,
} from '../shared/features'
import { private_folder_ensure } from '../runtime/feed_fs'
import { temps_swept, text_write } from './context_files'

export function features_file(home: string): string {
  assert(path.isAbsolute(home), 'the switches are kept in a definite place')
  return path.join(home, 'features.json')
}

function features_read(home: string, strict: boolean): Switched {
  temps_swept(home, (base) => base === path.basename(features_file(home)))

  const bytes = Buffer.alloc(features_file_bytes_max + 1)
  let count = 0
  let fd: number

  try {
    fd = fs.openSync(features_file(home), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
      fs.constants.O_NONBLOCK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (strict && code !== 'ENOENT' && code !== 'ELOOP') throw error
    return {}
  }

  try {
    const stat = fs.fstatSync(fd)

    if (!stat.isFile() || stat.nlink !== 1 || stat.size > features_file_bytes_max) return {}

    while (count < bytes.length) {
      const read = fs.readSync(fd, bytes, count, bytes.length - count, count)

      if (read === 0) break

      count += read
    }
  } catch (error) {
    if (strict) throw error
    return {}
  } finally {
    try {
      fs.closeSync(fd)
    } catch {}
  }

  if (count > features_file_bytes_max) return {}

  assert(count <= features_file_bytes_max, 'the switches read are bounded')
  return switched_parse(bytes.subarray(0, count).toString('utf8'))
}

export function features_switched(home: string | null): Switched {
  if (home === null) return {}
  return features_read(home, false)
}

export const feature_is_on = (name: Feature, home: string | null) =>
  feature_on(name, features_switched(home))

export function feature_switch(home: string, name: Feature, on: boolean): boolean {
  assert(feature_names.includes(name), 'a feature switched is on the list')
  const switched = { ...features_read(home, true), [name]: on }
  private_folder_ensure(home)
  temps_swept(home, (base) => base === path.basename(features_file(home)))
  text_write(features_file(home), `${JSON.stringify(switched, null, 2)}\n`)
  const read = features_switched(home)
  if (read[name] !== on) throw new Error('the switch did not read back')
  return feature_on(name, read)
}
