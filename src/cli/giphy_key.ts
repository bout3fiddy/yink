import fs from 'node:fs'
import path from 'node:path'
import { toml_parse } from '../runtime/runtime'
import { assert } from '../shared/assert'
import { text_write } from './board_context'
import { folder_held, temps_swept } from './context_files'
import { key_plain, voice_config_path } from './install_voice'

const folder_flags =
  fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
const file_flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK

export function giphy_config_path(): string {
  const file = path.join(path.dirname(voice_config_path()), 'giphy.toml')
  assert(path.isAbsolute(file), 'the key has a definite place')
  return file
}

function ancestors_plain(folder: string, create: boolean): boolean {
  const root = path.parse(folder).root
  const uid = process.getuid?.()
  let current = root

  for (const part of path.dirname(folder).slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })

    if (!stat) {
      if (create) continue
      return false
    }

    if (
      !stat.isDirectory() ||
      (uid !== undefined && stat.uid !== uid && stat.uid !== 0) ||
      ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000) !== 0))
    ) return false
  }

  return true
}

function folder_open_plain(folder: string, create: boolean): number | null {
  if (!ancestors_plain(folder, create)) return null

  if (create) {
    try {
      fs.mkdirSync(path.dirname(folder), { recursive: true, mode: 0o700 })
      fs.mkdirSync(folder, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null
    }
  }
  let held: number

  try {
    held = fs.openSync(folder, folder_flags)
  } catch {
    return null
  }

  let stat: fs.Stats

  try {
    stat = fs.fstatSync(held)
  } catch {
    close_quietly(held)
    return null
  }

  const uid = process.getuid?.()
  if (
    !stat.isDirectory() ||
    (uid !== undefined && stat.uid !== uid && stat.uid !== 0) ||
    ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000) !== 0))
  ) {
    close_quietly(held)
    return null
  }

  return held
}

function close_quietly(descriptor: number | null): void {
  if (descriptor === null) return
  try {
    fs.closeSync(descriptor)
  } catch {}
}

export function giphy_key(): string | null {
  const folder = path.dirname(giphy_config_path())
  const held = folder_open_plain(folder, false)
  if (held === null) return null
  const base = folder_held(held, folder)
  temps_swept(base, (name) => name === 'giphy.toml')
  let descriptor: number | null = null

  try {
    descriptor = fs.openSync(path.join(base, 'giphy.toml'), file_flags)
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
    close_quietly(descriptor)
    close_quietly(held)
  }
}

export function giphy_key_keep(key: string): void {
  assert(key_plain(key), 'only a plain key is kept')
  const file = giphy_config_path()
  const folder = path.dirname(file)
  const held = folder_open_plain(folder, true)
  if (held === null) throw new Error(`Cannot keep the Giphy key in ${folder}.`)
  try {
    temps_swept(folder_held(held, folder), (name) => name === 'giphy.toml')
    text_write(
      path.join(folder_held(held, folder), 'giphy.toml'),
      `# The key GIFs are looked for with, on giphy.com.\nkey = "${key}"\n`,
    )
  } finally {
    close_quietly(held)
  }
  if (giphy_key() !== key) throw new Error('The Giphy key was not kept.')
}
