import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { latency_rows } from './latency'

test('both engines keep the same phase boundaries, repeat and warm visits separate', () => {
  for (const engine of ['chromium', 'webkit']) {
    const output = [
      'unrelated log',
      'real a cellular line first {"sync_ms":8,"message_ms":50,"ready_ms":120}',
      'paired {"picker":"kept first","board":"atlas","first_ms":20,"all_ms":80}',
      'stage {"followed":"ledger","phone_ms":340,"stage_ms":320}',
      'stage {"followed":"ledger","phone_ms":310,"stage_ms":300}',
    ]
    const rows = latency_rows(output.join('\n'), engine, 2)
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      engine,
      repeat: 2,
      values: { to_message_ms: 42, to_paint_ms: 70, ready_ms: 120 },
    })
    expect(rows[1]!.scenario).toBe('paired picker kept first atlas')
    expect(rows[3]!.values.stage_ms).toBe(300)
  }
})

test('incomplete or reversed clocks never count as a fast sample', () => {
  for (const row of [
    { ready_ms: 20 },
    { sync_ms: 30, message_ms: 10, ready_ms: 60 },
    { sync_ms: 10, message_ms: 80, ready_ms: 60 },
  ]) {
    expect(() => latency_rows('paired ' + JSON.stringify(row), 'webkit', 1)).toThrow()
  }
})

test('the gate copies every test dependency needed to start its baseline board', () => {
  const workflow = readFileSync('.github/workflows/gate.yml', 'utf8')
  const copied = workflow
    .match(/cp --parents ([^]*?)\.\.\/main\b/)![1]!
    .match(/tests\/[\w./]+\.ts/g)!
  expect(copied).toContain('tests/fixtures/latency_board.ts')
  const scanner = new Bun.Transpiler({ loader: 'ts' })
  for (const file of copied) {
    for (const { path, kind } of scanner.scanImports(readFileSync(file, 'utf8'))) {
      if (!path.startsWith('.') || kind === 'dynamic-import') continue
      const local = join(dirname(file), path + '.ts')
      if (local.startsWith('tests/')) expect(copied).toContain(local)
    }
  }
})

test('the first list and the first drawing of the same board have distinct labels', () => {
  const sample = [
    'paired {"step":"first","board":"atlas","sync_ms":8,"message_ms":50,"ready_ms":120}',
    'paired {"picker":"first","board":"atlas","first_ms":20,"all_ms":80}',
  ]
  const rows = latency_rows(sample.join('\n'), 'webkit', 1)
  expect(new Set(rows.map((one) => one.scenario)).size).toBe(2)
})
