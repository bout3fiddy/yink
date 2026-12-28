import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { run_sync } from '../runtime/runtime'
import { cli_harness } from './cli_test_harness'

const { daemon, cleanup } = cli_harness()
afterEach(cleanup)

const names = ['ZONE_DNS', 'YINK_VOICE_KEY', 'SOME_API_KEY'] as const
const let_through = 'LET_THROUGH_KEY'

// Only whether a value is there is ever said: a failure must not print this computer's own keys.
const shows = (pid: number, value: string) =>
  run_sync(['ps', 'eww', '-o', 'command=', '-p', String(pid)]).stdout.includes(value)

test('an agent started on a board, its host and the board hold none of the keys', async () => {
  const saved = new Map([...names, let_through].map((name) => [name, process.env[name]]))
  for (const name of saved.keys()) process.env[name] = `leak-${name}`
  try {
    const board = await daemon()
    const said = path.join(board.dir, 'said.json')
    fs.writeFileSync(path.join(board.dir, 'claude'), [
      `#!${process.execPath}`, "import fs from 'node:fs'",
      `const held = { names: Object.keys(process.env), host: process.ppid, own: process.pid }`,
      `if (process.env.YINK_BOARD) fs.writeFileSync(${JSON.stringify(said)}, JSON.stringify(held))`,
      'setTimeout(() => {}, 30_000)',
    ].join('\n'), { mode: 0o700 })
    const config = path.join(board.dir, 'tldraw-sync')
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, 'agents.toml'),
      `[Claude]\nstart = "claude"\npermissions = "never-ask"\nenv = ["${let_through}"]\n`)
    await board.run('stop')
    await board.start()
    const session = (await board.run('session-create', '--name', 'Keys')).session.id as string
    const started = await fetch(
      `${board.origin}/api/whiteboard/agent/start?session=${session}`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: '{"agent":"Claude"}' })
    expect(started.status).toBe(200)
    const end = Date.now() + 15_000
    while (!fs.existsSync(said) && Date.now() < end) await Bun.sleep(50)
    const held = JSON.parse(fs.readFileSync(said, 'utf8')) as
      { names: string[]; host: number; own: number }
    const server = JSON.parse(fs.readFileSync(path.join(board.dir, 'server.json'), 'utf8')) as
      { pid: number }
    try {
      expect(held.names).toContain('PATH')
      expect(held.names).toContain(let_through)
      for (const name of names) {
        expect(held.names.includes(name)).toBe(false)
        for (const pid of [held.own, held.host, server.pid]) {
          expect(shows(pid, `leak-${name}`)).toBe(false)
        }
      }
      // The same look does find what was let through, so finding nothing means something.
      expect(shows(held.own, `leak-${let_through}`)).toBe(true)
    } finally {
      for (const pid of [held.host, held.own]) try { process.kill(pid, 'SIGKILL') } catch {}
    }
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value
    }
  }
}, 60_000)
