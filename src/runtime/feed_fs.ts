import fs from 'node:fs'

export type FeedFileSig = {
  readonly exists: boolean
  readonly ino: number
  readonly sig: string
}

export type FeedDirWatch = {
  close(): void
}

export function private_folder_ensure(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const { O_RDONLY, O_DIRECTORY } = fs.constants
  const descriptor = fs.openSync(directory, O_RDONLY | O_DIRECTORY)
  try {
    const stat = fs.fstatSync(descriptor)
    if (!stat.isDirectory()) {
      throw new Error(`${directory} is not an ordinary folder.`)
    }
    const uid = process.getuid?.()
    if (uid === undefined) return
    if (stat.uid === uid) {
      if ((stat.mode & 0o077) !== 0) fs.chmodSync(directory, 0o700)
    } else if ((stat.mode & 0o077) !== 0) {
      throw new Error(`${directory} is not private.`)
    }
  } finally {
    fs.closeSync(descriptor)
  }
}

export function feed_dir_check(directory: string): boolean {
  let link: fs.Stats | undefined
  try { link = fs.lstatSync(directory, { throwIfNoEntry: false }) } catch { return false }
  if (link === undefined) return false
  if (!link.isDirectory()) {
    throw new Error(`${directory} is not an ordinary folder.`)
  }
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants
  const descriptor = fs.openSync(directory, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  try {
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    if (uid === undefined) return true
    if (stat.uid === uid) {
      if ((stat.mode & 0o077) !== 0) fs.chmodSync(directory, 0o700)
    } else if ((stat.mode & 0o077) !== 0) {
      throw new Error(`${directory} is not private.`)
    }
    return true
  } finally {
    fs.closeSync(descriptor)
  }
}

export function feed_dir_ensure(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!feed_dir_check(directory)) {
    throw new Error(`${directory} is not an ordinary folder.`)
  }
}

export function feed_file_sig(file: string): FeedFileSig {
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.nlink !== 1) return { exists: false, ino: 0, sig: '' }
    return {
      exists: true,
      ino: st.ino,
      sig: `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.mode}`,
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
