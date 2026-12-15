import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { native_program, rtc_compatible, target } from './native'

test('only private installed executables for this machine can handle a board', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-native-'))
  try {
    const dir = path.join(root, 'lib', 'native', target)
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 })
    for (const name of ['rtc', 'png'] as const) {
      const file = path.join(dir, 'yink-' + name)
      expect(native_program(name, root)).toBeUndefined()
      fs.symlinkSync(process.execPath, file)
      expect(native_program(name, root)).toBeUndefined()
      fs.unlinkSync(file)
      fs.writeFileSync(file, '', { mode: 0o644 })
      expect(native_program(name, root)).toBeUndefined()
      fs.chmodSync(file, 0o777)
      expect(native_program(name, root)).toBeUndefined()
      fs.chmodSync(file, 0o755)
      expect(native_program(name, root)).toBe(fs.realpathSync(file))
      fs.chmodSync(dir, 0o775)
      expect(native_program(name, root)).toBeUndefined()
      fs.chmodSync(dir, 0o755)
    }
    const file = path.join(dir, 'yink-rtc')
    for (const [word, status] of [['1', 0], ['2', 0], ['1', 1]] as const) {
      fs.writeFileSync(file, '#!/bin/sh\necho yink-rtc-' + word + '\nexit ' + status + '\n')
      expect(rtc_compatible(file)).toBe(word === '1' && status === 0)
    }
    fs.unlinkSync(file)
    expect(rtc_compatible(file)).toBe(false)
  } finally {
    fs.rmSync(root, { force: true, recursive: true })
  }
})
