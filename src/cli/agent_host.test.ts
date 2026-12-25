import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { cli_harness } from './cli_test_harness'
import { work_kept_file, work_store } from './work_kept'

const { daemon, cleanup } = cli_harness()
afterEach(cleanup)

test('a host that leaves while the board is down keeps its answer on disk', async () => {
  const board = await daemon()
  const made = await board.run('session-create', '--name', 'Kept')
  const session = made.session.id as string
  const fake = path.join(board.dir, 'claude')
  fs.writeFileSync(fake, [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line)',
    "  if (m.type !== 'user') continue",
    "  console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Wren' }))",
    '}',
  ].join('\n'), { mode: 0o700 })
  const config = path.join(board.dir, 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  fs.writeFileSync(
    path.join(config, 'agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n',
  )
  const child = Bun.spawn(
    [process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
     '--session', session, '--agent', 'Claude'],
    {
      cwd: process.cwd(),
      env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    },
  )
  try {
    const agents = path.join(board.dir, 'agents')
    let binding = ''
    let member = ''
    for (let i = 0; i < 200 && binding === ''; i++) {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((name) => name.endsWith('.binding')) : []
      const members = await board.run('whiteboard-members', '--session', session)
      if (names.length === 1 && members.listening?.length === 1) {
        binding = path.join(agents, names[0]!)
        member = members.listening[0]
      } else await Bun.sleep(50)
    }
    expect(binding).not.toBe('')
    const store = work_store(work_kept_file(binding))
    const id = '00000000-0001-7aaa-8000-000000000001'
    const kept = [{ id, answer: { kind: 'ack' as const, id, state: 'updated' as const,
      message: 'Kept answer.' } }]
    store.write(kept)
    await board.run('stop')
    child.kill('SIGHUP')
    await child.exited
    await board.start()
    const after = await board.run('whiteboard-members', '--session', session)
    expect(after.members.map((one: { id: string }) => one.id)).toContain(member)
    expect(store.read()).toEqual(kept)
    expect(fs.existsSync(binding)).toBe(true)
  } finally {
    child.kill('SIGKILL')
  }
}, 60_000)
