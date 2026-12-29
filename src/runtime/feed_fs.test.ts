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
