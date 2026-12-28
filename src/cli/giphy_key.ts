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
  try {
    const { key } = toml_parse(fs.readFileSync(giphy_config_path(), 'utf8'))
    return typeof key === 'string' && key_plain(key) ? key : null
  } catch {
    return null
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
