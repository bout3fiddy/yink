// `yink install` against an agents file in every state a power cut or a hand can leave it: an
// existing file that names no agents is reported, and a first install writes the defaults.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agents_config_path } from '../server/agents_config'
import { install_main } from './install'

async function with_install_home(
  agents: string | null,
  run: () => Promise<number>,
): Promise<{ code: number | null; stderr: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-test-'))
  const config = path.join(root, 'config')
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(config, 'tldraw-sync'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(data, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(config, 'tldraw-sync', 'voice.toml'), 'hear = "here"\n', {
    mode: 0o600,
  })
  fs.writeFileSync(path.join(data, 'https.name'), 'not json\n', { mode: 0o600 })
  const saved = {
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    BOARD_DATA_DIR: process.env.BOARD_DATA_DIR,
  }
  process.env.XDG_CONFIG_HOME = config
  process.env.BOARD_DATA_DIR = data
  if (agents !== null) fs.writeFileSync(agents_config_path(), agents, { mode: 0o600 })
  const said: string[] = []
  const write = process.stderr.write
  process.stderr.write = ((chunk: unknown) => {
    said.push(String(chunk))
    return true
  }) as typeof process.stderr.write

  try {
    return { code: await run(), stderr: said.join('') }
  } finally {
    process.stderr.write = write
    if (saved.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = saved.XDG_CONFIG_HOME
    if (saved.BOARD_DATA_DIR === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved.BOARD_DATA_DIR
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('an agents file that names no agents is reported, never a fall-over', async () => {
  for (const kept of ['', '# nothing but a comment\n']) {
    let thrown: unknown = null
    let code: number | null = null
    let stderr: string | null = null
    try {
      const out = await with_install_home(kept, () => install_main(['--permissions', 'ask']))
      code = out.code
      stderr = out.stderr
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeNull()
    expect(code).toBe(1)
    expect(stderr).toContain('agents_config')
  }
})

test('a first install writes the default agents file', async () => {
  let written = ''
  const out = await with_install_home(null, async () => {
    const code = await install_main(['--permissions', 'ask'])
    written = fs.readFileSync(agents_config_path(), 'utf8')
    return code
  })
  expect(written).toContain('[Claude]')
  expect(out.code).toBe(1)
})
