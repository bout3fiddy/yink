import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repo_root } from '../cli/board_process'
import { which } from './runtime'

const node = which('node')

// A visitor gone before the answer aborts its request. One answered, taken or refused, does not.
test.skipIf(node === null)('on Node, only an upgrade left early is aborted', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'node-upgrades-'))
  try {
    const built = await Bun.build({
      entrypoints: [path.join(repo_root, 'tests', 'fixtures', 'serve_node_upgrades.ts')],
      target: 'node',
      format: 'esm',
      outdir: work,
      naming: 'upgrades.mjs',
    })
    expect(built.success).toBe(true)
    const ran = Bun.spawnSync([node!, path.join(work, 'upgrades.mjs')], {
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
      timeout: 15_000,
    })
    expect(ran.stderr.toString()).toBe('')
    expect(JSON.parse(ran.stdout.toString())).toEqual({
      left_early: { before: false, after: true, opened: 0 },
      answered: { live: false, refused: false },
      sent_early: 'hi',
    })
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}, 20_000)
