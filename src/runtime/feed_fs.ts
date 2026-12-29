// Filesystem helpers for read-only SQLite feed discovery and watching (runtime boundary).

import fs from 'node:fs'
import path from 'node:path'
import { folder_use } from '../cli/context_files'

export type FeedFileSig = {
  readonly exists: boolean
  readonly ino: number
  readonly sig: string
}

export type FeedDirWatch = {
  close(): void
}

export function feed_dir_ensure(directory: string): void {
  fs.mkdirSync(directory, { recursive: true })
}

const sidecar_suffixes = ['-wal', '-shm', '-journal'] as const

function feed_plain(stat: fs.Stats | null | undefined): boolean {
  if (!stat || !stat.isFile() || stat.nlink !== 1) return false
  const uid = process.getuid?.()
  return (uid === undefined || stat.uid === uid) && (stat.mode & 0o022) === 0
}

function file_open_plain(file: string): { fd: number; dev: number; ino: number } | null {
  try {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)
    const fd = fs.openSync(file, flags)
    const stat = fs.fstatSync(fd)
    if (feed_plain(stat)) return { fd, dev: stat.dev, ino: stat.ino }
    fs.closeSync(fd)
    return null
  } catch {
    return null
  }
}

function file_held(fd: number, file: string): string {
  const { dev, ino } = fs.fstatSync(fd)
  const held = process.platform === 'darwin' ? `/.vol/${dev}/${ino}` : `/proc/self/fd/${fd}`
  if (fs.existsSync(held)) return held
  return process.platform === 'darwin' ? file : held
}

export function feed_read_use<T>(
  file: string,
  use: (open_path: string, verify: () => boolean) => T,
): T | null {
  try {
    return folder_use([path.dirname(file)], (held) => {
      const held_file = path.join(held, path.basename(file))
      const main = file_open_plain(held_file)
      if (main === null) return null
      try {
        for (const suffix of sidecar_suffixes) {
          const side = fs.lstatSync(`${held_file}${suffix}`, { throwIfNoEntry: false })
          if (side && !feed_plain(side)) return null
        }
        const verify = () => {
          const l = fs.lstatSync(file, { throwIfNoEntry: false })
          return l !== undefined && feed_plain(l) && l.dev === main.dev && l.ino === main.ino
        }
        return use(file_held(main.fd, held_file), verify)
      } finally {
        fs.closeSync(main.fd)
      }
    })
  } catch {
    return null
  }
}

export function feed_file_readable(file: string): boolean {
  return feed_read_use(file, (_open_path, verify) => verify()) === true
}

export function feed_file_sig(file: string): FeedFileSig {
  try {
    const st = fs.lstatSync(file)
    if (!feed_plain(st)) return { exists: false, ino: 0, sig: '' }
    return {
      exists: true,
      ino: st.ino,
      sig: `${st.ino}:${st.size}:${Math.round(st.mtimeMs)}:${st.uid}:${st.mode}`,
    }
  } catch {
    return { exists: false, ino: 0, sig: '' }
  }
}

export function feed_dir_watch(
  directory: string,
  on_change: (filename: string | null) => void,
): FeedDirWatch | null {
  try {
    if (!fs.lstatSync(directory).isDirectory()) return null
    const watcher = fs.watch(directory, (_ev, filename) => {
      on_change(typeof filename === 'string' ? filename : null)
    })
    watcher.unref?.()
    return { close: () => watcher.close() }
  } catch {
    return null
  }
}
