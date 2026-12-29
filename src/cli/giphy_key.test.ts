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
