import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { install_home, settings_read, settings_write, yink_env } from './yink_env'

test('Yink settings win while existing service and SDK settings survive', () => {
  const env = {
    TLDRAW_SYNC_WAY_IN: '1',
    TLDRAW_SYNC_HOME: 'old-home',
    TLDRAW_LICENSE_KEY: 'user',
    YINK_WAY_IN: '0',
    YINK_PACKS: 'catalog',
  }
  yink_env(env)
  expect(env).toMatchObject({
    TLDRAW_SYNC_WAY_IN: '0',
    TLDRAW_SYNC_HOME: 'old-home',
    TLDRAW_SYNC_PACKS: 'catalog',
    TLDRAW_LICENSE_KEY: 'user',
  })
})

test('install_home maps flat, current link and release folders to one home', () => {
  expect(install_home('/opt/yink')).toBe('/opt/yink')
  expect(install_home('/opt/yink/current')).toBe('/opt/yink')
  expect(install_home('/opt/yink/releases/2.0.0.abc')).toBe('/opt/yink')
})

test('settings_write writes mode 0600 and settings_read refuses links and loose modes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-'))
  try {
    const file = path.join(root, 'settings.json')
    settings_write(file, {
      YINK_WAY_IN: 'saved',
      YINK_PORT: '8444',
      OTHER: 'ignored',
      YINK_HOME: '/ignored',
    })
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(settings_read(file)).toEqual({ YINK_PORT: '8444', YINK_WAY_IN: 'saved' })

    // Explicit legacy override is not clobbered by a saved YINK_* alias.
    const env: NodeJS.ProcessEnv = { TLDRAW_SYNC_WAY_IN: 'override' }
    yink_env(env, root)
    expect(env.TLDRAW_SYNC_WAY_IN).toBe('override')
    expect(env.YINK_PORT).toBe('8444')
    expect(env.TLDRAW_SYNC_PORT).toBe('8444')

    const link = path.join(root, 'link.json')
    fs.symlinkSync(file, link)
    expect(settings_read(link)).toEqual({})

    fs.chmodSync(file, 0o664)
    expect(settings_read(file)).toEqual({})
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
