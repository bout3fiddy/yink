import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function run_fuzzer(trace_script: string) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-fuzz-test-'))
  const fake_bin = path.join(work, 'bombadil')
  const fake_cli = path.join(work, 'src/cli/main.ts')
  const calls = path.join(work, 'calls.jsonl')
  try {
    fs.mkdirSync(path.join(work, 'dist'), { recursive: true })
    fs.mkdirSync(path.join(work, 'tests'), { recursive: true })
    fs.mkdirSync(path.join(work, 'tmp/bombadil/v0.9.0/node_modules/@antithesishq/bombadil'), {
      recursive: true,
    })
    fs.mkdirSync(path.dirname(fake_cli), { recursive: true })
    fs.writeFileSync(path.join(work, 'dist/index.html'), '<html></html>')
    fs.writeFileSync(path.join(work, 'tests/fuzz_ui_rules.mjs'), '')
    fs.writeFileSync(
      path.join(work, 'tmp/bombadil/v0.9.0/node_modules/@antithesishq/bombadil/package.json'),
      '{}',
    )
    fs.writeFileSync(
      fake_bin,
      `#!/bin/sh\nif [ "$1" = trace ]; then\n${trace_script}\nfi\nexit 0\n`,
      { mode: 0o755 },
    )
    fs.writeFileSync(
      fake_cli,
      [
        '#!/usr/bin/env bun',
        "import fs from 'node:fs'",
        'const args = process.argv.slice(2)',
        'fs.appendFileSync(process.env.CALLS!, JSON.stringify({',
        '  command: args[0], board: process.env.BOARD_DATA_DIR,',
        '}) + "\\n")',
        "console.log(JSON.stringify(args.includes('whiteboard-link')",
        "  ? { code: 'linked', session: '0123456789abcdef' }",
        "  : { status: 'success' }))",
      ].join('\n'),
    )
    const result = spawnSync(
      process.execPath,
      [path.resolve('src/dev/fuzz_ui.ts'), '--bin', fake_bin, '--seconds', '1'],
      {
        cwd: work,
        env: { ...process.env, CHROME: fake_bin, CALLS: calls },
        encoding: 'utf8',
        timeout: 20_000,
      },
    )
    const entries = fs.existsSync(calls)
      ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean)
        .map((line) => JSON.parse(line) as { command?: string; board?: string })
      : []
    const board = entries.find((entry) => entry.command === 'start')?.board
    const stopped = entries.some((entry) => entry.command === 'stop')
    return { result, board, stopped }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

function expect_cleaned(run: { board?: string; stopped: boolean }) {
  try {
    expect(run.board).toBeTruthy()
    expect(run.stopped).toBe(true)
    expect(fs.existsSync(run.board!)).toBe(false)
  } finally {
    if (run.board) fs.rmSync(run.board, { recursive: true, force: true })
  }
}

test('fuzz_ui fails on trace, zero-state, or violation and always stops its board', () => {
  const failed = run_fuzzer('exit 2')
  expect(failed.result.status).not.toBe(0)
  expect(failed.result.stdout + failed.result.stderr).not.toContain('0 states, 0 violation types')
  expect_cleaned(failed)

  const empty = run_fuzzer('exit 0')
  expect(empty.result.status).not.toBe(0)
  expect(empty.result.stderr).toContain('No states explored')
  expect_cleaned(empty)

  const violated = run_fuzzer("printf '{\"violations\":[{\"name\":\"bad\"}]}\\n'\nexit 0")
  expect(violated.result.status).not.toBe(0)
  expect(violated.result.stderr).toContain('Violations: bad')
  expect_cleaned(violated)

  const ok = run_fuzzer("printf '{\"violations\":[]}\\n'\nexit 0")
  expect(ok.result.status).toBe(0)
  expect(ok.result.stdout).toContain('1 states, 0 violation types')
  expect_cleaned(ok)
}, 30_000)
