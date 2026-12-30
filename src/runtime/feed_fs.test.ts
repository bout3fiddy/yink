import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feed_dir_ensure } from './feed_fs'

test('a feeds folder is private and an old group-writable one is repaired', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-fs-')))
  const old_umask = process.umask(0o002)
  try {
    const fresh = path.join(root, 'fresh')
    feed_dir_ensure(fresh)
    expect(fs.statSync(fresh).mode & 0o077).toBe(0)

    const old = path.join(root, 'old')
    fs.mkdirSync(old, { mode: 0o700 })
    fs.chmodSync(old, 0o775)
    feed_dir_ensure(old)
    expect(fs.statSync(old).mode & 0o077).toBe(0)

    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside, { mode: 0o700 })
    fs.chmodSync(outside, 0o775)
    const link = path.join(root, 'link')
    fs.symlinkSync(outside, link)
    expect(() => feed_dir_ensure(link)).toThrow()
    expect(fs.statSync(outside).mode & 0o077).toBe(0o075)

    const linked_parent = path.join(root, 'linked-parent')
    fs.symlinkSync(outside, linked_parent)
    expect(() => feed_dir_ensure(path.join(linked_parent, 'feeds'))).not.toThrow()
    expect(fs.statSync(path.join(outside, 'feeds')).mode & 0o077).toBe(0)
    expect(fs.statSync(outside).mode & 0o077).toBe(0o075)
  } finally {
    process.umask(old_umask)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a feed watcher refuses a link or a file in the folder place', async () => {
  const { feed_dir_watch } = await import('./feed_fs')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-watch-')))
  try {
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside, { mode: 0o700 })
    const link = path.join(root, 'link')
    fs.symlinkSync(outside, link)
    const file = path.join(root, 'afile')
    fs.writeFileSync(file, 'not a folder')

    expect(feed_dir_watch(link, () => {})).toBeNull()
    expect(feed_dir_watch(file, () => {})).toBeNull()

    const folder = path.join(root, 'feeds')
    fs.mkdirSync(folder, { mode: 0o700 })
    const watcher = feed_dir_watch(folder, () => {})
    try {
      expect(watcher).not.toBeNull()
    } finally {
      watcher?.close()
    }
    expect(feed_dir_watch(path.join(root, 'gone'), () => {})).toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a private folder refuses an other-owned loose folder and tightens own loose', async () => {
  const { private_folder_ensure } = await import('./feed_fs')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-private-fs-')))
  const real = process.getuid
  const own = real?.() ?? 1000
  try {
    fs.chmodSync(root, 0o775)
    Object.defineProperty(process, 'getuid', { value: () => own + 4000, configurable: true })
    expect(() => private_folder_ensure(root)).toThrow()
    expect(fs.statSync(root).mode & 0o077).toBe(0o075)

    if (real === undefined) Reflect.deleteProperty(process, 'getuid')
    else Object.defineProperty(process, 'getuid', { value: real, configurable: true })
    private_folder_ensure(root)
    expect(fs.statSync(root).mode & 0o077).toBe(0)
  } finally {
    if (real === undefined) Reflect.deleteProperty(process, 'getuid')
    else Object.defineProperty(process, 'getuid', { value: real, configurable: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})
