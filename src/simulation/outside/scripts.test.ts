import { expect, test } from 'bun:test'
import { runtime_install, type Packs } from '../yink/install'
import { prng_named } from './chance'
import { Clock } from './clock'
import { Computer } from './computer'
import { Host, Network } from './network'
import { child_process_module } from './programs'

const reads = `
const { file, sql } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
const Db = typeof Bun === 'undefined'
  ? require('node:sqlite').DatabaseSync : require('bun:sqlite').Database
const db = new Db(file)
db.exec('PRAGMA busy_timeout = 1000')
console.log(JSON.stringify(db.prepare(sql).all()))
db.close()
`

function made(runtime: 'node' | 'bun') {
  const clock = new Clock(Date.UTC(2026, 0, 1))
  const network = new Network(clock, prng_named(1, 'network'))
  const host = network.host_add(new Host('mac', '192.168.1.2'))
  const computer = new Computer(clock, network, host, prng_named(1, 'mac'), 'ada')
  computer.install('/bin/waits', { live: () => {} })
  runtime_install(computer, {} as Packs, runtime)
  const program = computer.start('/bin/waits', [])
  const { spawnSync } = child_process_module(program)
  const run = (source: string, input: object, timeout?: number) =>
    spawnSync(`/opt/homebrew/bin/${runtime}`, ['-e', source], {
      input: JSON.stringify(input), encoding: 'utf8', timeout,
    })
  return { clock, computer, program, run }
}

async function held_ms({ clock, program }: ReturnType<typeof made>): Promise<number> {
  const began_ms = clock.elapsed_ms()
  let goes_on_ms = -1
  clock.after(0, program, () => void (goes_on_ms = clock.elapsed_ms()))
  await clock.run_until(() => goes_on_ms >= 0, 10_000)
  return goes_on_ms - began_ms
}

for (const runtime of ['node', 'bun'] as const) {
  test(`a script that is waited for reads what it is given, with ${runtime}`, async () => {
    const all = made(runtime)
    const input = { file: ':memory:', sql: 'SELECT 9007199254740991 AS most' }
    expect(all.run(reads, input)).toMatchObject({
      status: 0, signal: null, stderr: '', stdout: '[{"most":9007199254740991}]\n',
    })
    expect(await held_ms(all)).toBeGreaterThan(0)
  })
}

test('a script that is waited for says why it ended, and nobody else hears of it', () => {
  const { computer, run } = made('node')
  const said = run(reads, { file: '/nowhere/a.sqlite', sql: 'SELECT 1' })
  expect(said.status).toBe(1)
  expect(said.stderr).toContain('unable to open database file')
  expect(computer.ended.map(({ ending: { error } }) => error)).toEqual([null])
})

test('a script that takes longer than it may is given up', async () => {
  const all = made('node')
  const { clock, computer, run } = all
  const input = { file: '/tmp/a.sqlite', sql: 'SELECT 1' }
  expect(run(reads, input, 500)).toMatchObject({ status: 0 })
  const { node } = computer.files.find('/tmp/a.sqlite', 0, 'open')
  node!.database!.locked_until_ms = clock.elapsed_ms() + 5000
  expect(run(reads, input, 500).error).toMatchObject({ code: 'ETIMEDOUT' })
  expect(await held_ms(all)).toBeGreaterThanOrEqual(500)
})
