import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { giphy_config_path, giphy_key, giphy_key_keep } from './giphy_key'

const config_root = (): string =>
  fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'giphy-key-test-')))

function with_config(run: () => void): void {
  const root = config_root()
  const previous = process.env.XDG_CONFIG_HOME

  process.env.XDG_CONFIG_HOME = root
  try {
    run()
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('the Giphy key is not read through a link put in its place', () => {
  with_config(() => {
    fs.mkdirSync(path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync'))
    const outside = path.join(process.env.XDG_CONFIG_HOME!, 'outside.toml')
    fs.writeFileSync(outside, 'key = "abcdefghijklmnopqrstuvwx"\n', { mode: 0o600 })
    fs.symlinkSync(outside, giphy_config_path())

    expect(giphy_key()).toBeNull()
  })
})

test('the kept Giphy key is read back from its own ordinary file', () => {
  with_config(() => {
    giphy_key_keep('zyxwvutsrqponmlkjihgfedc')

    expect(giphy_key()).toBe('zyxwvutsrqponmlkjihgfedc')
  })
})

test('a Giphy key file other users can read is not used', () => {
  with_config(() => {
    fs.mkdirSync(path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync'), { mode: 0o700 })
    const file = giphy_config_path()
    fs.writeFileSync(file, 'key = "abcdefghijklmnopqrstuvwx"\n', { mode: 0o600 })

    for (const mode of [0o640, 0o604, 0o644, 0o660, 0o666]) {
      fs.chmodSync(file, mode)
      expect(giphy_key()).toBeNull()
    }
  })
})

test('the Giphy key is read and kept only in its own ordinary folder', () => {
  with_config(() => {
    const root = process.env.XDG_CONFIG_HOME!
    const folder = path.join(root, 'tldraw-sync')
    const outside = path.join(root, 'outside')
    const key = 'abcdefghijklmnopqrstuvwx'
    fs.mkdirSync(outside, { mode: 0o700 })
    fs.writeFileSync(path.join(outside, 'giphy.toml'), `key = "${key}"\n`, { mode: 0o600 })
    fs.symlinkSync(outside, folder)

    expect(giphy_key()).toBeNull()
    expect(() => giphy_key_keep('zyxwvutsrqponmlkjihgfedc')).toThrow()
    expect(fs.readdirSync(outside)).toEqual(['giphy.toml'])
    expect(fs.readFileSync(path.join(outside, 'giphy.toml'), 'utf8')).toBe(`key = "${key}"\n`)
  })
})

test('a Giphy key in a folder other users can write is not used', () => {
  with_config(() => {
    const folder = path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync')
    fs.mkdirSync(folder, { mode: 0o700 })
    fs.writeFileSync(path.join(folder, 'giphy.toml'), 'key = "abcdefghijklmnopqrstuvwx"\n', {
      mode: 0o600,
    })
    for (const mode of [0o770, 0o775, 0o777]) {
      fs.chmodSync(folder, mode)
      expect(giphy_key()).toBeNull()
      expect(() => giphy_key_keep('zyxwvutsrqponmlkjihgfedc')).toThrow()
    }
  })
})

test('a Giphy key in a folder whose parent others can write is refused', () => {
  with_config(() => {
    const root = process.env.XDG_CONFIG_HOME!
    const folder = path.join(root, 'tldraw-sync')
    const key = 'abcdefghijklmnopqrstuvwx'
    fs.mkdirSync(folder, { mode: 0o700 })
    fs.writeFileSync(giphy_config_path(), `key = "${key}"\n`, { mode: 0o600 })
    fs.chmodSync(root, 0o777)

    expect(giphy_key()).toBeNull()
    expect(fs.readFileSync(giphy_config_path(), 'utf8')).toBe(`key = "${key}"\n`)
    expect(() => giphy_key_keep('zyxwvutsrqponmlkjihgfedc')).toThrow()
    expect(fs.readFileSync(giphy_config_path(), 'utf8')).toBe(`key = "${key}"\n`)
    fs.chmodSync(root, 0o700)
  })
})

function dead_pid(): number {
  for (let pid = 4_000_000; pid < 4_100_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return pid
    }
  }
  throw new Error('no dead pid found')
}

test('the Giphy key sweeps a dead writer working copy', () => {
  with_config(() => {
    const folder = path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync')
    fs.mkdirSync(folder, { mode: 0o700 })
    fs.writeFileSync(path.join(folder, 'giphy.toml'), 'key = "abcdefghijklmnopqrstuvwx"\n', {
      mode: 0o600,
    })
    const orphaned = path.join(folder, `giphy.toml.${dead_pid()}.tmp`)
    fs.writeFileSync(orphaned, 'key = "zyxwvutsrqponmlkjihgfedc"\n', { mode: 0o600 })

    expect(giphy_key()).toBe('abcdefghijklmnopqrstuvwx')
    expect(fs.existsSync(orphaned)).toBe(false)
  })
})

test('a folder swapped for a link mid-save is refused without a fatal assertion', async () => {
  const { spyOn } = await import('bun:test')
  with_config(() => {
    const folder = path.join(process.env.XDG_CONFIG_HOME!, 'tldraw-sync')
    fs.mkdirSync(folder, { mode: 0o700 })
    const outside = path.join(process.env.XDG_CONFIG_HOME!, 'outside')
    fs.mkdirSync(outside, { mode: 0o700 })
    const moved = path.join(process.env.XDG_CONFIG_HOME!, 'moved')
    const real_open = fs.openSync
    let swapped = false
    const spy = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
      const fd = (real_open as (...a: unknown[]) => number)(...args)
      if (args[0] === folder && fd >= 0 && !swapped) {
        swapped = true
        fs.renameSync(folder, moved)
        fs.symlinkSync(outside, folder)
      }
      return fd
    }) as typeof fs.openSync)
    let caught: unknown = null

    try {
      giphy_key_keep('zyxwvutsrqponmlkjihgfedc')
    } catch (error) {
      caught = error
    } finally {
      spy.mockRestore()
      fs.rmSync(folder, { force: true })
      fs.renameSync(moved, folder)
    }

    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe('Error')
    expect(fs.existsSync(path.join(outside, 'giphy.toml'))).toBe(false)
  })
})
