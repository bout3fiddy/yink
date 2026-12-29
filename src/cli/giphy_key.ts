// The person's own key for Giphy, kept beside the voice's: readable by them alone, and read only
// by the server that asks Giphy with it.

import fs from 'node:fs'
import path from 'node:path'
import { toml_parse } from '../runtime/runtime'
import { assert } from '../shared/assert'
import { folder_forced, text_write } from './board_context'
import { key_plain, voice_config_path } from './install_voice'

export function giphy_config_path(): string {
  const file = path.join(path.dirname(voice_config_path()), 'giphy.toml')
  assert(path.isAbsolute(file), 'the key has a definite place')
  return file
}

export function giphy_key(): string | null {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let descriptor: number | null = null

  try {
    descriptor = fs.openSync(giphy_config_path(), flags)
    const stat = fs.fstatSync(descriptor)

    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.size > 4096
    ) return null

    const bytes = Buffer.alloc(stat.size)
    const count = fs.readSync(descriptor, bytes, 0, bytes.length, 0)

    if (count !== bytes.length) return null

    const { key } = toml_parse(bytes.toString('utf8'))
    return typeof key === 'string' && key_plain(key) ? key : null
  } catch {
    return null
  } finally {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor)
      } catch {}
    }
  }
}

export function giphy_key_keep(key: string): void {
  assert(key_plain(key), 'only a plain key is kept')
  const file = giphy_config_path()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  text_write(file, `# The key GIFs are looked for with, on giphy.com.\nkey = "${key}"\n`)
  folder_forced(path.dirname(file))
  assert(giphy_key() === key, 'the key reads back')
}
