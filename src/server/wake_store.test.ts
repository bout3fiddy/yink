import { expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { disk_open } from './storage'
import { wake_read, wake_save } from './wake_store'

function record(session: string, receiver: string) {
  return {
    session,
    scope: 'b'.repeat(64),
    receiver,
    attempt: null,
    tries: 0,
    last_success_ms: null,
    last_error: null,
  }
}

test('directory sync failure after wake registry commit keeps registration', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-store-')))
  const sync = fs.fsyncSync.bind(fs)
  try {
    const disk = disk_open(directory)
    wake_save(disk, [record('aaaaaaaaaaaaaaaa', 'phone')])
    const next = [record('bbbbbbbbbbbbbbbb', 'tablet')]
    const failing = spyOn(fs, 'fsyncSync').mockImplementation((fd: number, ...rest: unknown[]) => {
      if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return (sync as (fd: number, ...args: unknown[]) => number)(fd, ...rest)
    })
    let caught: unknown = null
    try {
      wake_save(disk, next)
    } catch (error) {
      caught = error
    } finally {
      failing.mockRestore()
    }
    expect(caught).toBeNull()
    expect(wake_read(disk)).toEqual(next)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
