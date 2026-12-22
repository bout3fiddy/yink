// Filesystem helpers for read-only SQLite feed discovery and watching (runtime boundary).

import fs from 'node:fs'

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

export function feed_file_sig(file: string): FeedFileSig {
  try {
    const st = fs.statSync(file)
    return {
      exists: true,
      ino: st.ino,
      sig: `${st.ino}:${st.size}:${Math.round(st.mtimeMs)}`,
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
    const watcher = fs.watch(directory, (_ev, filename) => {
      on_change(typeof filename === 'string' ? filename : null)
    })
    watcher.unref?.()
    return { close: () => watcher.close() }
  } catch {
    return null
  }
}
