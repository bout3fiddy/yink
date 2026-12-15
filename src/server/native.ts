// A helper is part of this installation. Never search the caller's directory or PATH.
// A source checkout and an unsupported machine both work without a native build.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { repo_root } from '../cli/board_process'
import { assert } from '../shared/assert'

type Helper = 'rtc' | 'png'
export const target = process.platform + '-' + process.arch

export function native_program(name: Helper, root = repo_root): string | undefined {
  assert(name === 'rtc' || name === 'png', 'a known helper')
  assert(path.isAbsolute(root), 'an installation has an absolute address')
  try {
    let file = fs.realpathSync(root)
    const uid = process.getuid?.()
    for (const piece of ['lib', 'native', target, 'yink-' + name]) {
      file = path.join(file, piece)
      const info = fs.lstatSync(file)
      if (info.uid !== uid && info.uid !== 0) return
      if (info.isSymbolicLink() || (info.mode & 0o022) !== 0) return
      if (piece.startsWith('yink-') && !info.isFile()) return
    }
    fs.accessSync(file, fs.constants.X_OK)
    return file
  } catch {
    return undefined
  }
}

// Check once before choosing a peer, outside a meeting. An incompatible binary, missing
// runtime library or failed launch leaves the original peer available. No network or secrets.
export function rtc_compatible(binary: string): boolean {
  assert(path.isAbsolute(binary), 'only an installed program')
  const result = spawnSync(binary, ['--check'], {
    env: {}, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000, maxBuffer: 128,
  })
  if (result.error || result.status !== 0) return false
  assert(Buffer.isBuffer(result.stdout), 'the helper returned its protocol version as bytes')
  return result.stdout.toString() === 'yink-rtc-1\n'
}
