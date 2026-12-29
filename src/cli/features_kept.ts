// This computer's own switches for the flagged features (shared/features.ts), kept in
// features.json beside the boards' folders. The server, the command line and each agent's host
// read the file whenever they ask, so a switch holds from the next thing asked, with nothing
// started again. No file, or one that cannot be read, is no switch: the build's own say stands.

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
import { text_write } from './context_files'

export function features_file(home: string): string {
  assert(path.isAbsolute(home), 'the switches are kept in a definite place')
  return path.join(home, 'features.json')
}

// `home` is null where no folders are served, as under test: nothing is switched there.
export function features_switched(home: string | null): Switched {
  if (home === null) return {}

  const bytes = Buffer.alloc(features_file_bytes_max + 1)
  let count = 0

  try {
    const fd = fs.openSync(features_file(home), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
      fs.constants.O_NONBLOCK)

    try {
      const stat = fs.fstatSync(fd)

      if (!stat.isFile() || stat.nlink !== 1 || stat.size > features_file_bytes_max) return {}

      while (count < bytes.length) {
        const read = fs.readSync(fd, bytes, count, bytes.length - count, count)

        if (read === 0) break

        count += read
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return {}
  }

  if (count > features_file_bytes_max) return {}

  assert(count <= features_file_bytes_max, 'the switches read are bounded')
  return switched_parse(bytes.subarray(0, count).toString('utf8'))
}

export const feature_is_on = (name: Feature, home: string | null) =>
  feature_on(name, features_switched(home))

// Switches one feature on this computer and leaves the others as they were. Returns whether
// the feature is then on: one built on another stays off while that other is off.
export function feature_switch(home: string, name: Feature, on: boolean): boolean {
  assert(feature_names.includes(name), 'a feature switched is on the list')
  const switched = { ...features_switched(home), [name]: on }
  private_folder_ensure(home)
  text_write(features_file(home), `${JSON.stringify(switched, null, 2)}\n`)
  const read = features_switched(home)
  if (read[name] !== on) throw new Error('the switch did not read back')
  return feature_on(name, read)
}
