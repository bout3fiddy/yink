import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WorkflowThinking } from '../shared/workflows'
import { models_said } from './workflow_commands'

const opus: WorkflowThinking = { agent: 'Claude', model: 'opus', effort: null }
const neon: WorkflowThinking = { agent: 'Antigravity', model: 'gemini-4-neon', effort: 'xhigh' }

test('a workflow is listed with its fallback after its model', () => {
  expect(models_said({ thinking: neon, fallback: opus })).toBe(
    'Antigravity gemini-4-neon at xhigh → Claude opus',
  )
  expect(models_said({ thinking: neon, fallback: null })).toBe('Antigravity gemini-4-neon at xhigh')
  expect(models_said({ thinking: null, fallback: opus })).toBeNull()
})

// A pipe holds a bounded buffer: a longer answer was cut there when the command exited after
// printing, in any output mode (#179).
for (const mode of ['json', 'human', 'quiet'] as const) {
  test(`${mode} output longer than a pipe holds arrives whole`, async () => {
    const output = path.join(import.meta.dir, 'output.ts')
    const source = `import { outcome_print, printed, success } from ${JSON.stringify(output)}
      process.stdout.isTTY
      const words = 'x'.repeat(500_000)
      outcome_print(success('long', words, words, { words }), ${JSON.stringify(mode)})
      await printed
      process.exit(0)`
    const child = Bun.spawn(['bun', '-e', source], { stdout: 'pipe' })
    await Bun.sleep(150)
    const got = await new Response(child.stdout).text()
    const words = mode === 'json' ? JSON.parse(got).words : got.trimEnd()
    expect(words.length).toBe(500_000)
  })
}

// `yink install` prints progress directly, so main's drain before process.exit must wait for it
// too when stdout is piped (#185).
test('a piped install drains its progress and pairing instructions before exiting', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-drain-'))
  try {
    const config = path.join(root, 'config', 'tldraw-sync')
    const data = path.join(root, 'data')
    fs.mkdirSync(config, { recursive: true })
    fs.mkdirSync(data, { recursive: true })
    const program = 'p'.repeat(9000)
    let agents = ''
    for (let i = 0; i < 8; i++) {
      agents += `[A${i}]\nstart = "${program}${i}"\npermissions = "ask"\nfolder = "~"\n\n`
    }
    fs.writeFileSync(path.join(config, 'agents.toml'), agents)
    fs.writeFileSync(
      path.join(data, 'https.name'),
      `${JSON.stringify({ name: 'abcdefghijkl.yink.app', secret: 'a'.repeat(64) })}\n`,
      { mode: 0o600 },
    )
    const env = {
      ...process.env,
      HOME: root,
      XDG_CONFIG_HOME: path.join(root, 'config'),
      BOARD_DATA_DIR: data,
      PATH: '/usr/bin:/bin',
    }
    const cli = path.join(import.meta.dir, 'main.ts')
    const cmd = '"$1" "$2" install --voice here | (sleep 0.5; cat)'
    const child = Bun.spawn(['sh', '-c', cmd, 'sh', process.execPath, cli], {
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const stdout = await new Response(child.stdout).text()
    await child.exited
    expect(stdout).toContain('ready to connect once the board runs')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
