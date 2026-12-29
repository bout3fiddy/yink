// The site's boards went blank five seconds after they opened at tldraw-sync.com: its build gave
// the demo page no licence key, and every check ran on loopback, where the canvas asks for none.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { license_ours } from './canvas_license'
import { site_license_bind } from './site_license'

const page = '<!doctype html>\n<html lang="en">\n  <head></head>\n</html>\n'

test('the site build binds our key into the demo page, whatever its environment holds', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-license-'))
  const file = path.join(folder, 'demo.html')
  const before = process.env.TLDRAW_LICENSE_KEY

  try {
    process.env.TLDRAW_LICENSE_KEY = 'tldraw-2026-12-16/WyJhYmMiXQ.trial'
    fs.writeFileSync(file, page)
    site_license_bind(folder)
    const bound = `<html data-canvas-license="${license_ours}" lang="en">`
    expect(fs.readFileSync(file, 'utf8')).toContain(bound)
  } finally {
    if (before === undefined) delete process.env.TLDRAW_LICENSE_KEY
    else process.env.TLDRAW_LICENSE_KEY = before
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('the site build makes the installer flush settings around its rename', async () => {
  const { install_file_durable } = await import('../cli/context_files')
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-install-'))
  const file = path.join(folder, 'install')
  const script = fs.readFileSync(new URL('../../site/install', import.meta.url), 'utf8')
  try {
    fs.writeFileSync(file, script)
    install_file_durable(folder)
    const built = fs.readFileSync(file, 'utf8')
    expect(built).toContain('settings_sync_js=')
    expect(built.indexOf('settings_sync "$partial"')).toBeLessThan(
      built.indexOf('mv -f "$partial" "$settings_file"'),
    )
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('the site build makes a failed update restore settings durably', async () => {
  const { install_file_durable } = await import('../cli/context_files')
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-restore-'))
  const file = path.join(folder, 'install')
  const script = fs.readFileSync(new URL('../../site/install', import.meta.url), 'utf8')
  try {
    fs.writeFileSync(file, script)
    install_file_durable(folder)
    const built = fs.readFileSync(file, 'utf8')
    const copy = built.indexOf('cp -p "$tmp/settings" "$settings_file.restore"')
    const sync = built.indexOf('settings_sync "$settings_file.restore"')
    const replace = built.indexOf('mv -f "$settings_file.restore" "$settings_file"')
    expect(copy).toBeGreaterThanOrEqual(0)
    expect(copy).toBeLessThan(sync)
    expect(sync).toBeLessThan(replace)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('the site build refuses links and second names at demo.html and install', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'site-links-')))
  const folder = path.join(root, 'dist-site')
  const demo = path.join(folder, 'demo.html')
  const install = path.join(folder, 'install')
  const outside = path.join(root, 'outside.html')
  fs.mkdirSync(folder, { mode: 0o700 })

  try {
    fs.writeFileSync(demo, page, { mode: 0o600 })
    site_license_bind(folder)
    expect(fs.readFileSync(demo, 'utf8')).toContain('data-canvas-license=')

    fs.rmSync(demo)
    fs.writeFileSync(outside, page, { mode: 0o600 })
    fs.symlinkSync(outside, demo)
    expect(() => site_license_bind(folder)).toThrow()
    expect(fs.readFileSync(outside, 'utf8')).toBe(page)

    fs.rmSync(demo)
    fs.linkSync(outside, demo)
    expect(() => site_license_bind(folder)).toThrow()
    expect(fs.readFileSync(outside, 'utf8')).toBe(page)
    expect(fs.lstatSync(outside).nlink).toBe(2)

    fs.rmSync(demo)
    fs.writeFileSync(demo, page, { mode: 0o600 })
    fs.symlinkSync(outside, install)
    expect(() => site_license_bind(folder)).toThrow()
    expect(fs.readFileSync(outside, 'utf8')).toBe(page)

    fs.rmSync(install)
    fs.symlinkSync(path.join(root, 'gone'), install)
    expect(() => site_license_bind(folder)).toThrow()

    fs.rmSync(install)
    const linked = path.join(root, 'linked-site')
    fs.symlinkSync(folder, linked)
    expect(() => site_license_bind(linked)).toThrow()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
