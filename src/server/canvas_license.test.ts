import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as editor from '@tldraw/editor'
import { license_end_ms, license_file, license_ours, license_read } from './canvas_license'

// The canvas's own check, which tldraw exports but leaves out of its typings.
type Checked = {
  readonly isLicenseParseable: boolean
  readonly isDomainValid?: boolean
  readonly isAnnualLicenseExpired?: boolean
  readonly isLicensedWithWatermark?: boolean
}
type Check = {
  verbose: boolean
  getLicenseFromKey(key: string): Promise<Checked>
  dispose(): void
}
const { LicenseManager } = editor as unknown as { LicenseManager: new (key?: string) => Check }

test('a board carries a key of its own from the environment or the data directory, or ours', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-license-'))

  try {
    expect(license_read(dir, {})).toBe(license_ours)
    fs.writeFileSync(path.join(dir, license_file), ' tldraw-2026-12-01/WyJhYmMiXQ.sig+/=\n')
    expect(license_read(dir, {})).toBe('tldraw-2026-12-01/WyJhYmMiXQ.sig+/=')
    expect(license_read(dir, { TLDRAW_LICENSE_KEY: 'from-env' })).toBe('from-env')
    expect(license_read(dir, { TLDRAW_LICENSE: 'other-name' })).toBe('other-name')

    // Nothing that could leave the attribute it is written into: ours is used instead.
    for (const bad of ['a"b', 'a b', '<script>', 'x'.repeat(4097), '']) {
      fs.writeFileSync(path.join(dir, license_file), bad)
      expect(license_read(dir, {})).toBe(license_ours)
    }

    expect(license_read(dir, { TLDRAW_LICENSE_KEY: 'a">b' })).toBe(license_ours)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Checked as the canvas checks it, on the addresses it is for. A key copied wrong, or one a newer
// canvas no longer takes, blanks every board over https five seconds after it opens, and nothing
// on loopback shows it.
test('our key is good on a handshake server, a name and the site, until it ends', async () => {
  const labels = ['b'.repeat(26), 'k3f9q2mz7x4c', 'www']
  const handshake_hosts = labels.map((name) => `${name}.yink.app`)
  expect(typeof LicenseManager).toBe('function')
  const window_before = Object.getOwnPropertyDescriptor(globalThis, 'window')

  try {
    const hosts = [
      ...handshake_hosts,
      'yink.app',
      'myhost.tailb8020a.ts.net',
      'tldraw-sync.com',
      'yink.app.example.net',
    ]
    for (const host of hosts) {
      const origin = `https://${host}`
      const location = { href: `${origin}/`, origin, protocol: 'https:', hostname: host }
      Object.defineProperty(globalThis, 'window', { value: { location }, configurable: true })
      const canvas = new LicenseManager(undefined)
      canvas.verbose = false
      const found = await canvas.getLicenseFromKey(license_ours)
      canvas.dispose()

      expect(found.isLicenseParseable).toBe(true)
      expect({ host, domain: found.isDomainValid }).toEqual({
        host,
        domain: host !== 'yink.app.example.net' && host !== 'tldraw-sync.com',
      })
      expect(found.isAnnualLicenseExpired).toBe(false)
      expect(found.isLicensedWithWatermark).toBe(true)
    }
  } finally {
    if (window_before === undefined) delete (globalThis as { window?: unknown }).window
    else Object.defineProperty(globalThis, 'window', window_before)
  }
})

// The person's own key ends after the day it names, the whole of which still counts; a perpetual
// key never ends here, and a key that names no day is taken as it is.
test('a key ends the day after the day it names, unless it is perpetual', () => {
  const key = (flags: number, day: string) =>
    `tldraw-test/${btoa(JSON.stringify(['t', ['*'], flags, day]))}.c2ln`
  expect(license_end_ms(key(16, '2026-12-16'))).toBe(Date.parse('2026-12-17T00:00:00Z'))
  expect(license_end_ms(license_ours)).toBe(Date.parse('2027-12-15T00:00:00Z'))
  expect(license_end_ms(key(2, '2020-01-01'))).toBeNull()

  for (const odd of ['tldraw-2026-12-01/WyJhYmMiXQ.sig+/=', 'from-env', 'a/b.c', key(16, 'soon')]) {
    expect(license_end_ms(odd)).toBeNull()
  }
})

// The key file is read through an O_NOFOLLOW descriptor: a link, a second name or a pipe put in
// its place must never be read as the person's key, and an ordinary file is read as before.
test('a linked or piped key file is not read, an ordinary one is', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'license-links-'))
  const outside = path.join(root, 'outside-key.txt')
  const key = 'tldraw-2026-12-01/WyJhYmMiXQ.sig+/='
  const file = path.join(root, license_file)

  try {
    fs.writeFileSync(outside, key)

    fs.symlinkSync(outside, file)
    expect(license_read(root, {})).toBe(license_ours)
    fs.unlinkSync(file)

    fs.linkSync(outside, file)
    expect(license_read(root, {})).toBe(license_ours)
    fs.unlinkSync(file)

    expect(license_read(root, {})).toBe(license_ours)

    fs.writeFileSync(file, ` ${key}\n`)
    expect(license_read(root, {})).toBe(key)

    fs.unlinkSync(file)
    fs.writeFileSync(file, 'x'.repeat(4097))
    expect(license_read(root, {})).toBe(license_ours)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
