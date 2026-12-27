import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Options } from './commands'
import { feature_switched } from './feature_commands'
import type { Outcome } from './output'

const prior_data_dir = process.env.BOARD_DATA_DIR
const temporary: string[] = []

afterEach(() => {
  if (prior_data_dir === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = prior_data_dir
  while (temporary.length > 0) fs.rmSync(temporary.pop()!, { recursive: true, force: true })
})

test('a feature switch that cannot be saved is an ordinary failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-switch-'))
  temporary.push(root)
  const blocked = path.join(root, 'data')
  fs.writeFileSync(blocked, '')
  process.env.BOARD_DATA_DIR = blocked

  for (const on of [true, false]) {
    let outcome: Outcome | null = null
    try {
      outcome = feature_switched({ name: 'workflows' } as Options, on)
    } catch {}
    expect(outcome).toMatchObject({
      kind: 'failure',
      code: 'feature_not_saved',
      next_action: { action: 'ask_human' },
    })
    expect(outcome?.kind === 'failure' && outcome.message.endsWith('.')).toBe(true)
  }
})
