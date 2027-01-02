import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { cli_harness } from './cli_test_harness'
import { work_kept_file, work_store } from './work_kept'
import type { WorkKept } from './agent_host_core'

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
    const store = work_seen(work_kept_file(binding))
    const id = '00000000-0001-7aaa-8000-000000000001'
    const kept = [{ id, answer: { kind: 'ack' as const, id, state: 'updated' as const,
      message: 'Kept answer.' } }]
    work_store(work_kept_file(binding)).write(kept)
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

const work_seen = (file: string) => ({
  read(): readonly WorkKept[] {
    if (!fs.existsSync(file)) return []
    const seen = JSON.parse(fs.readFileSync(file, 'utf8')) as
      readonly WorkKept[] | { readonly kept: readonly WorkKept[] }
    return 'kept' in seen ? seen.kept : seen
  },
})

async function until(check: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms
  while (Date.now() < end) if (await check()) return true; else await Bun.sleep(50)
  return false
}

test('an ended host delivers its kept answer once and leaves no files', async () => {
  for (const signal of ['SIGINT', 'SIGHUP'] as const) {
    const board = await daemon()
    const s = (await board.run('session-create', '--name', 'Kept')).session.id as string
    const fake = path.join(board.dir, 'claude')
    const seen = path.join(board.dir, `seen-${signal}`)
    const go = path.join(board.dir, `go-${signal}`)
    const id = '11111111-1111-4111-8111-111111111111'
    const q = '00000000-0001-7aaa-8000-000000000001'
    const ans = 'The answer finished while the board was away.'
    fs.writeFileSync(fake, [
      `#!${process.execPath}`, "import fs from 'node:fs'",
      "import { createInterface } from 'node:readline'",
      `const sid='${id}',p=(o)=>console.log(JSON.stringify({...o,session_id:sid}))`,
      'const w = (ms) => new Promise((r) => setTimeout(r, ms))',
      'for await (const line of createInterface({ input: process.stdin })) {',
      'const m = JSON.parse(line); if (m.type !== "user") continue',
      'p({type:"user",isReplay:true,uuid:m.uuid})',
      'const t = m.message.content.map((q) => q.text ?? "").join(" ")',
      'if(t.includes("Choose")){p({type:"result",subtype:"success",result:"Wren"});continue}',
      `fs.writeFileSync(${JSON.stringify(seen)}, 'request')`,
      `while (!fs.existsSync(${JSON.stringify(go)})) await w(10)`,
      `p({type:'result',subtype:'success',result:${JSON.stringify(ans)}})`, 
      '}',
    ].join('\n'), { mode: 0o700 })
    const config = path.join(board.dir, 'tldraw-sync'); fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, 'agents.toml'),
      '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
      '--session', s, '--agent', 'Claude'], {
      cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    try {
      const agents = path.join(board.dir, 'agents'); let binding = '', member = ''
      expect(await until(async () => {
        const names = fs.existsSync(agents)
          ? fs.readdirSync(agents).filter((n) => n.endsWith('.binding')) : []
        const members = await board.run('whiteboard-members', '--session', s)
        if (names.length !== 1 || members.listening?.length !== 1) return false
        binding = path.join(agents, names[0]!); member = members.listening[0]
        return true
      })).toBe(true)
      const sent = await fetch(`${board.origin}/api/whiteboard/event/v2?session=${s}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
          kind: 'sketch_notify', text: 'Finish this.', include_sketch: false, request_id: q }) })
      expect(sent.status).toBe(200)
      expect(await until(() => fs.existsSync(seen))).toBe(true)
      await board.run('stop'); fs.writeFileSync(go, 'go')
      const work = work_kept_file(binding), store = work_seen(work)
      expect(await until(() => store.read().some((x) => x.answer?.message === ans))).toBe(true)
      child.kill(signal); await child.exited; await board.start()
      expect(await until(async () => {
        const chat = await (await fetch(`${board.origin}/api/whiteboard/chat?session=${s}`)).json()
        return chat.items?.some((x: { request_id?: string; reply?: string }) =>
          x.request_id === q && x.reply === ans) === true
      })).toBe(true)
      expect(await until(() => !fs.existsSync(binding) && !fs.existsSync(work))).toBe(true)
      const after = await board.run('whiteboard-members', '--session', s)
      expect(after.members.some((x: { id: string }) => x.id === member)).toBe(false)
    } finally { child.kill('SIGKILL') }
  }
}, 120_000)

type Chat = { items?: Item[]; sleeping?: string[] }
type Item = { request_id?: string; reply?: string; state?: string }

test('an agent ended owing nothing is not woken for the next message', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Idle')).session.id as string
  const fake = path.join(board.dir, 'claude')
  const sid = '22222222-2222-4222-8222-222222222222'
  fs.writeFileSync(fake, [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    `const p = (o) => console.log(JSON.stringify({ ...o, session_id: '${sid}' }))`,
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line); if (m.type !== "user") continue',
    'p({ type: "user", isReplay: true, uuid: m.uuid })',
    'const text = m.message.content.map((part) => part.text ?? "").join(" ")',
    "const result = text.includes('Choose') ? 'Wren' : 'Answered.'",
    'p({ type: "result", subtype: "success", result })',
    '}',
  ].join('\n'), { mode: 0o700 })
  const config = path.join(board.dir, 'tldraw-sync'); fs.mkdirSync(config, { recursive: true })
  fs.writeFileSync(path.join(config, 'agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host_spawn = () => Bun.spawn(
    [process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
     '--session', session, '--agent', 'Claude'],
    { cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  const first = '00000000-0001-7aaa-8000-000000000041'
  const second = '00000000-0001-7aaa-8000-000000000042'
  const chat = async () => (await (await fetch(
    `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat
  const send = async (request_id: string, text: string) => {
    const sent = await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'sketch_notify', text, include_sketch: false, request_id }) })
    expect(sent.status).toBe(200)
  }
  const item = async (request_id: string) =>
    (await chat()).items?.find((found) => found.request_id === request_id)
  const child = host_spawn()
  let next: ReturnType<typeof host_spawn> | undefined
  try {
    const agents = path.join(board.dir, 'agents')
    let binding = ''
    expect(await until(async () => {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((name) => name.endsWith('.binding')) : []
      if (names.length !== 1) return false
      binding = path.join(agents, names[0]!)
      const members = await board.run('whiteboard-members', '--session', session)
      return (members.listening ?? []).length === 1
    })).toBe(true)
    await send(first, 'Say it again.')
    expect(await until(async () => (await item(first))?.reply === 'Answered.')).toBe(true)
    const store = work_seen(work_kept_file(binding))
    expect(await until(() => store.read().length === 0)).toBe(true)
    await board.run('stop')
    child.kill('SIGINT'); await child.exited
    expect(fs.readdirSync(agents).filter((name) => name.endsWith('.sleep'))).toEqual([])
    expect(fs.existsSync(binding)).toBe(true)
    await board.start()
    expect(((await chat()).sleeping ?? []).length).toBe(0)
    await send(second, 'Is anybody still here?'); await Bun.sleep(2_000)
    expect((await item(second))?.state).toBe('queued')
    next = host_spawn()
    expect(await until(async () => (await item(second))?.reply === 'Answered.', 30_000)).toBe(true)
  } finally {
    next?.kill('SIGKILL')
    child.kill('SIGKILL')
  }
}, 180_000)

test('an answer kept past a board restart reaches the board when its agent ends', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Late')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const request = '00000000-0001-7aaa-8000-000000000051', answer = 'Answered after the restart.'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'; import { createInterface } from 'node:readline'",
    'const w = (ms) => new Promise((r) => setTimeout(r, ms))',
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line); if (m.type !== "user") continue',
    "console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    'const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    "const p = (o) => console.log(JSON.stringify({ ...o, session_id:",
    "  '33333333-3333-4333-8333-333333333333' }))",
    'if (!t.includes("Choose")) {',
    `  fs.writeFileSync(${JSON.stringify(at('seen'))}, '')`,
    `  while (!fs.existsSync(${JSON.stringify(at('release'))})) await w(10)`,
    '}',
    `const result = t.includes("Choose") ? "Wren" : ${JSON.stringify(answer)}`,
    'p({ type: "result", subtype: "success", result })',
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const child = Bun.spawn(
    [process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
     '--session', session, '--agent', 'Claude'],
    { cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  try {
    let binding = '', member = ''
    expect(await until(async () => {
      const dir = at('agents')
      const names = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((n) => n.endsWith('.binding')) : []
      const members = await board.run('whiteboard-members', '--session', session)
      if (names.length !== 1 || members.listening?.length !== 1) return false
      binding = path.join(dir, names[0]!)
      member = members.listening[0]
      return true
    })).toBe(true)
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'sketch_notify', text: 'Take your time.',
        include_sketch: false, request_id: request }) })).status).toBe(200)
    expect(await until(() => fs.existsSync(at('seen')))).toBe(true)
    await board.run('stop'); fs.writeFileSync(at('release'), '')
    const work = work_kept_file(binding)
    expect(await until(() =>
      work_seen(work).read().some((x) => x.answer !== undefined))).toBe(true)
    process.kill(child.pid, 'SIGSTOP'); await board.start()
    expect(await until(async () =>
      fetch(`${board.origin}/api/status?server=1`).then((got) => got.ok, () => false))).toBe(true)
    process.kill(child.pid, 'SIGINT'); process.kill(child.pid, 'SIGCONT'); await child.exited
    expect(await until(async () => {
      const chat = await (await fetch(
        `${board.origin}/api/whiteboard/chat?session=${session}`)).json() as Chat
      return chat.items?.some((x) => x.request_id === request && x.reply === answer) === true
    }, 15_000)).toBe(true)
    expect(await until(() => !fs.existsSync(binding) && !fs.existsSync(work))).toBe(true)
    const after = await board.run('whiteboard-members', '--session', session)
    expect(after.members.some((one: { id: string }) => one.id === member)).toBe(false)
  } finally {
    child.kill('SIGKILL')
  }
}, 120_000)

test('a host finds its renamed board folder and starts its program again', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Mechanics')).session.id as string
  const pidfile = path.join(board.dir, 'pid'), cwdfile = path.join(board.dir, 'cwd')
  const at = (name: string) => path.join(board.dir, name)
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`, "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    "const p = (o) => console.log(JSON.stringify({ ...o, session_id:",
    "  '44444444-4444-4444-8444-444444444444' }))",
    "if (process.argv.includes('--replay-user-messages')) {",
    `  fs.writeFileSync(${JSON.stringify(pidfile)}, String(process.pid))`,
    `  fs.writeFileSync(${JSON.stringify(cwdfile)}, process.cwd())`, '}',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line); if (m.type !== "user") continue',
    "  p({ type: 'user', isReplay: true, uuid: m.uuid })",
    "  const t = m.message.content.map((part) => part.text ?? '').join(' ')",
    "  p({ type: 'result', subtype: 'success',",
    "    result: t.includes('Choose') ? 'Wren' : 'Answered.' })",
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  try {
    const agents = at('agents'), log = path.join(agents, `${session}-${child.pid}.log`)
    const logged = (text: string) =>
      fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes(text)
    expect(await until(async () => {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((n) => n.endsWith('.binding')) : []
      return names.length === 1 && fs.existsSync(pidfile) && logged('joined as')
    })).toBe(true)
    const { context_home, folder_ensure } = await import('./board_context')
    expect((await board.run('session-rename', '--session', session, '--name', 'Physics')))
      .toMatchObject({ code: 'session_renamed' })
    const home = context_home(board.dir, path.join(board.dir, 'own'))
    const moved = folder_ensure(home, session, 'Physics')
    process.kill(Number(fs.readFileSync(pidfile, 'utf8')), 'SIGKILL')
    expect(await until(() => logged('stopped from outside'))).toBe(true)
    const request = '00000000-0001-7aaa-8000-000000000061'
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'sketch_notify', text: 'Are you there?',
        include_sketch: false, request_id: request }) })).status).toBe(200)
    type Chat = { items?: { request_id?: string; reply?: string }[] }
    const item = async () => ((await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat)
      .items?.find((one) => one.request_id === request)
    expect(await until(async () => (await item())?.reply === 'Answered.', 5_000)).toBe(true)
    expect(fs.readFileSync(cwdfile, 'utf8')).toBe(moved.folder)
  } finally {
    child.kill('SIGKILL')
  }
}, 60_000)

test('the last line a program prints is read before its end is reported', async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const { agy_engine } = await import('./agent_host')
  const { AgyBridge } = await import('./agy_bridge')
  const line = `${JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', response: 'Answered.' },
  })}\n`
  const fake = () => {
    const emitter = new EventEmitter()
    const stdout = new PassThrough()
    const stdin = new PassThrough()
    Object.assign(emitter, {
      stdout, stdin, pid: 424242, exitCode: 0, signalCode: null, kill: () => true,
    })
    return { emitter, stdout }
  }
  const ended = async (exit_first: boolean) => {
    const { emitter, stdout } = fake()
    const order: string[] = []
    let read = 0
    const engine = agy_engine(emitter as unknown as Parameters<typeof agy_engine>[0],
      new AgyBridge('x'), {
        argv: ['fake-agy'],
        cwd: process.cwd(),
        log_fd: 2,
        env: process.env,
        read: () => {
          order.push('read')
          read += 1
        },
        log: () => {},
      })
    engine.exits(() => order.push('gone'))
    if (exit_first) {
      emitter.emit('exit', 0)
      await new Promise((done) => setTimeout(done, 20))
      stdout.write(line)
      await new Promise((done) => setTimeout(done, 20))
    } else {
      stdout.write(line)
      await new Promise((done) => setTimeout(done, 20))
      emitter.emit('exit', 0)
    }
    stdout.end()
    emitter.emit('close', 0)
    await new Promise((done) => setTimeout(done, 20))
    return { order, read }
  }
  expect(await ended(true)).toEqual({ order: ['read', 'gone'], read: 1 })
  expect(await ended(false)).toEqual({ order: ['read', 'gone'], read: 1 })
})

test('a host joining as the board restarts waits and joins', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Restart')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const seen = at('seen')
  const go = at('go')
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    'const w = (ms) => new Promise((resolve) => setTimeout(resolve, ms))',
    'let first = true',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line)',
    "  if (m.type !== 'user') continue",
    '  if (first) {',
    '    first = false',
    `    fs.writeFileSync(${JSON.stringify(seen)}, 'naming')`,
    `    while (!fs.existsSync(${JSON.stringify(go)})) await w(10)`,
    '  }',
    "  console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Wren' }))",
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let paused = false
  try {
    expect(await until(() => fs.existsSync(seen))).toBe(true)
    process.kill(board.started.pid, 'SIGSTOP')
    paused = true
    fs.writeFileSync(go, 'go')
    await Bun.sleep(2_500)
    process.kill(board.started.pid, 'SIGCONT')
    paused = false
    expect(await until(async () => {
      if (host.exitCode !== null) return false
      const got = await board.run('whiteboard-members', '--session', session)
      return Array.isArray(got.members) &&
        got.members.some((m: { label: string }) => m.label === 'Wren')
    }, 12_000)).toBe(true)
    expect(host.exitCode).toBeNull()
  } finally {
    if (paused) process.kill(board.started.pid, 'SIGCONT')
    host.kill('SIGKILL')
    await host.exited
  }
}, 60_000)

test('an answer the board refuses while storage is busy is sent again', async () => {
  const { Database } = await import('bun:sqlite')
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Busy')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const answer = 'The answer written while the board could not store it.'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`, "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    "const p = (o) => console.log(JSON.stringify({ ...o, session_id:",
    "  '66666666-6666-4666-8666-666666666666' }))",
    'const w = (ms) => new Promise((resolve) => setTimeout(resolve, ms))',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line); if (m.type !== "user") continue',
    '  p({ type: "user", isReplay: true, uuid: m.uuid })',
    '  const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    '  if (t.includes("Choose")) {',
    '    p({ type: "result", subtype: "success", result: "Wren" }); continue',
    '  }',
    `  fs.writeFileSync(${JSON.stringify(at('seen'))}, 'seen')`,
    `  while (!fs.existsSync(${JSON.stringify(at('go'))})) await w(10)`,
    `  p({ type: "result", subtype: "success", result: ${JSON.stringify(answer)} })`,
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const lock = new Database(at(`sessions/${session}/board.sqlite`))
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  try {
    const agents = at('agents')
    expect(await until(async () => {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((name) => name.endsWith('.binding')) : []
      const members = await board.run('whiteboard-members', '--session', session)
      return names.length === 1 && (members.listening ?? []).length === 1
    })).toBe(true)
    const request = '00000000-0001-7aaa-8000-000000000081'
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'sketch_notify', text: 'Store this.', include_sketch: false,
        request_id: request }) })).status).toBe(200)
    expect(await until(() => fs.existsSync(at('seen')))).toBe(true)
    for (let i = 0; i < 200; i++) {
      try { lock.exec('BEGIN IMMEDIATE'); break } catch { await Bun.sleep(10) }
    }
    fs.writeFileSync(at('go'), 'go')
    const binding = path.join(agents, fs.readdirSync(agents)
      .find((name) => name.endsWith('.binding'))!)
    const store = work_seen(work_kept_file(binding))
    expect(await until(() => store.read().some((one) => one.answer?.message === answer)))
      .toBe(true)
    const log = path.join(agents, fs.readdirSync(agents).find((name) => name.endsWith('.log'))!)
    expect(await until(() =>
      fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('refused 503'))).toBe(true)
    lock.exec('ROLLBACK'); lock.close()
    type Chat = { items?: { request_id?: string; reply?: string }[] }
    const item = async () => ((await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat)
      .items?.find((one) => one.request_id === request)
    expect(await until(async () => (await item())?.reply === answer, 10_000)).toBe(true)
  } finally {
    try { lock.exec('ROLLBACK'); lock.close() } catch {}
    child.kill('SIGKILL')
  }
}, 120_000)
function crossed_fake(ask: string): string {
  return [`#!${process.execPath}`, "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    "const sid = '77777777-7777-4777-8777-777777777777'",
    'const print = (value) => console.log(JSON.stringify({ ...value, session_id: sid }))',
    "const control = (request_id, command) => print({ type: 'control_request', request_id,",
    "request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command } } })",
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line)', "if (m.type === 'control_response') {",
    "if (m.response.response.behavior === 'allow')",
    "print({ type: 'result', subtype: 'success', result: 'Allowed.' }); continue }",
    "if (m.type !== 'user') continue",
    "print({ type: 'user', isReplay: true, uuid: m.uuid })",
    "const text = m.message.content.map((part) => part.text ?? '').join(' ')",
    "if (text.includes('Choose')) {",
    "print({ type: 'result', subtype: 'success', result: 'Wren' }); continue }",
    `while (!fs.existsSync(${JSON.stringify(ask)})) await Bun.sleep(10)`,
    "control('first', 'first-command'); control('second', 'second-command')", '}',
  ].join('\n') }
test('the shown question answer releases a turn when asks cross', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Crossed')).session.id as string
  const at = (name: string) => path.join(board.dir, name), ask = at('ask')
  fs.writeFileSync(at('claude'), crossed_fake(ask), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true }); fs.writeFileSync(
    at('tldraw-sync/agents.toml'), '[Claude]\nstart="claude"\npermissions="ask"\nfolder = "~"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined
  try {
    expect(await until(async () => (await board.run('whiteboard-members', '--session', session))
      .listening?.length === 1)).toBe(true)
    let posts = 0, release = () => {}
    const done = new Promise<void>((resolve) => { release = resolve }), root = board.origin
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        const url = new URL(request.url), target = `${root}${url.pathname}${url.search}`
        const body = request.method === 'GET' ? undefined : await request.text()
        const forward = () => fetch(target, {
          method: request.method, headers: request.headers, body })
        if (url.pathname === '/api/status') {
          const status = await (await fetch(target)).json() as Record<string, unknown>;
          return Response.json({ ...status, port: proxy!.port })
        }
        if (url.pathname === '/api/whiteboard/question') {
          const detail = (JSON.parse(body!) as { detail?: string }).detail
          if (detail === 'first-command') await Promise.race([done, Bun.sleep(1_000)])
          if (detail === 'first-command' || detail === 'second-command') {
            const response = await forward(); posts += 1
            if (detail === 'second-command') release()
            return response
          } }
        return forward() } })
    const file = at('server.json'), state = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(state), port: proxy.port }))
    const id = '00000000-0001-7aaa-8000-000000000091'
    expect((await fetch(`${root}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Run', include_sketch: false, request_id: id })
    })).status).toBe(200)
    type Item = { id: string; request_id?: string; state?: string; reply?: string | null;
      question?: { key: string } }
    const item = async () => ((await (await fetch(`${root}/api/whiteboard/chat?session=${session}`)
    ).json()) as { items?: Item[] })
      .items?.find((one) => one.request_id === id)
    expect(await until(async () => /received|working/.test((await item())?.state ?? ''))).toBe(true)
    fs.writeFileSync(ask, 'ask'); expect(await until(() => posts === 2)).toBe(true)
    const shown = await item(), q = shown!.question!
    expect((await fetch(`${root}/api/whiteboard/event/choose?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: shown!.id, key: q.key, choice: 1 }) })).status).toBe(200)
    expect(await until(async () => (await item())?.reply === 'Allowed.', 3_000)).toBe(true)
  } finally {
    host.kill('SIGKILL'); await host.exited; proxy?.stop(true)
  }
}, 60_000)

test('a host never falls over when its program is gone as it is handed a message', async () => {
  const node = Bun.which('node')
  expect(node).not.toBeNull()
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Closed')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const built = Bun.spawnSync([process.execPath, 'build', path.join(import.meta.dir, 'release.ts'),
    '--target=node', '--format=esm', '--minify-syntax', '--minify-whitespace',
    '--outfile', at('yink.mjs')])
  expect(built.exitCode, built.stderr.toString()).toBe(0)
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    'setInterval(() => {}, 1000)',
    'const rl = createInterface({ input: process.stdin })',
    'let first = true',
    'for await (const line of rl) {',
    '  const m = JSON.parse(line)',
    "  if (m.type !== 'user') continue",
    "  console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    '  if (!first) continue',
    '  first = false',
    "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Wren' }))",
    '  rl.close()',
    '  process.stdin.destroy()',
    '  fs.closeSync(0)',
    `  fs.writeFileSync(${JSON.stringify(at('closed'))}, 'closed')`,
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host = Bun.spawn([node!, at('yink.mjs'), 'agent-host', '--session', session,
    '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  try {
    expect(await until(async () => {
      if (!fs.existsSync(at('closed'))) return false
      const members = await board.run('whiteboard-members', '--session', session)
      return (members.listening ?? []).length === 1
    })).toBe(true)
    const request = '00000000-0001-7aaa-8000-0000000000a2'
    const sent = await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'sketch_notify', text: 'x'.repeat(4000), include_sketch: false,
        request_id: request,
      }),
    })
    expect(sent.status).toBe(200)
    await Bun.sleep(1_500)
    expect(host.exitCode).toBeNull()
  } finally {
    host.kill('SIGKILL'); await host.exited
  }
}, 60_000)

test('a woken agent resumes on the model it slept with', async () => {
  const previous = process.env.TLDRAW_SYNC_WARM_AGENTS
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  try {
    const board = await daemon()
    const session = (await board.run('session-create', '--name', 'Model')).session.id as string
    const at = (name: string) => path.join(board.dir, name)
    const argv = at('argv')
    fs.writeFileSync(at('claude'), [
      `#!${process.execPath}`,
      "import fs from 'node:fs'",
      "import { createInterface } from 'node:readline'",
      "if (process.argv.includes('--version')) { console.log('2.1.358 (Claude Code)'); " +
        'process.exit(0) }',
      `fs.appendFileSync(${JSON.stringify(argv)}, process.argv.slice(2).join(' ') + '\\n')`,
      "const sid = '88888888-8888-4888-8888-888888888888'",
      'const p = (o) => console.log(JSON.stringify({ ...o, session_id: sid }))',
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const m = JSON.parse(line)',
      "  if (m.type !== 'user') continue",
      '  p({ type: "user", isReplay: true, uuid: m.uuid })',
      '  const t = m.message.content.map((part) => part.text ?? "").join(" ")',
      '  p({ type: "result", subtype: "success", result: t.includes("Choose") ? "Wren" : "Ok." })',
      '}',
    ].join('\n'), { mode: 0o700 })
    fs.mkdirSync(at('tldraw-sync'), { recursive: true })
    const config = at('tldraw-sync/agents.toml')
    const config_text = (model: string) =>
      `[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\nmodel = "${model}"\n`
    fs.writeFileSync(config, config_text('model-old'))
    const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
      '--session', session, '--agent', 'Claude'], {
      cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}`,
        TLDRAW_SYNC_IDLE_HIBERNATE_MS: '50', TLDRAW_SYNC_IDLE_TICK_MS: '50' },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
    try {
      const agents = at('agents')
      expect(await until(() => fs.existsSync(argv) &&
        fs.readdirSync(agents).some((name) => name.endsWith('.binding')))).toBe(true)
      expect(await until(() => host.exitCode !== null)).toBe(true)
      expect(fs.readdirSync(agents).some((name) => name.endsWith('.sleep'))).toBe(true)
      const model = () => {
        const words = fs.readFileSync(argv, 'utf8').trim().split('\n')[0]!.split(' ')
        return words[words.indexOf('--model') + 1]
      }
      expect(model()).toBe('model-old')
      fs.rmSync(argv)
      fs.writeFileSync(config, config_text('model-new'))
      const request = '00000000-0001-7aaa-8000-0000000000c1'
      expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'sketch_notify', text: 'Are you there?',
          include_sketch: false, request_id: request }) })).status).toBe(200)
      expect(await until(() => fs.existsSync(argv) &&
        fs.readFileSync(argv, 'utf8').trim() !== '')).toBe(true)
      expect(model()).toBe('model-old')
      expect(fs.readFileSync(argv, 'utf8').includes('--system-prompt-snapshot off')).toBe(true)
    } finally {
      host.kill('SIGKILL')
      await host.exited
    }
  } finally {
    if (previous === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    else process.env.TLDRAW_SYNC_WARM_AGENTS = previous
  }
}, 60_000)

test('a backward clock correction leaves the host listening', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Clock')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const answer = 'Answered.'
  const first = '00000000-0001-7aaa-8000-0000000000d1'
  const second = '00000000-0001-7aaa-8000-0000000000d2'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'\nimport { createInterface } from 'node:readline'",
    'const p = (o) => console.log(JSON.stringify(o))',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line)',
    "  if (m.type !== 'user') continue",
    '  p({ type: "user", isReplay: true, uuid: m.uuid })',
    '  const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    '  const result = t.includes("Choose") ? "Wren" : "Answered."',
    '  if (t.includes("Choose")) { p({ type: "result", subtype: "success", result }); continue }',
    `  fs.writeFileSync(${JSON.stringify(at('seen'))}, 'seen')`,
    `  while (!fs.existsSync(${JSON.stringify(at('go'))})) await Bun.sleep(10)`,
    '  p({ type: "result", subtype: "success", result })',
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  fs.writeFileSync(at('offset'), '0')
  fs.writeFileSync(at('clock.mjs'), [
    "import fs from 'node:fs'",
    'const real = Date.now.bind(Date)',
    `Date.now = () => real() + Number(fs.readFileSync(${JSON.stringify(at('offset'))}, 'utf8'))`,
  ].join('\n'))
  const host = Bun.spawn(
    [process.execPath, '--preload', at('clock.mjs'), path.join(import.meta.dir, 'main.ts'),
     'agent-host', '--session', session, '--agent', 'Claude'],
    { cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}`,
      TLDRAW_SYNC_DAEMON_GONE_MS: '100' },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  try {
    expect(await until(async () => {
      const names = fs.existsSync(at('agents')) ? fs.readdirSync(at('agents')) : []
      const members = await board.run('whiteboard-members', '--session', session)
      return names.some((name) => name.endsWith('.binding')) && members.listening?.length === 1
    })).toBe(true)
    const send = (request_id: string, text: string) =>
      fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'sketch_notify', text, include_sketch: false, request_id }) })
    expect((await send(first, 'Hold this.')).status).toBe(200)
    expect(await until(() => fs.existsSync(at('seen')))).toBe(true)
    fs.writeFileSync(at('offset'), String(-60 * 60 * 1000))
    await board.run('stop')
    await Bun.sleep(1_500)
    expect(host.exitCode).toBeNull()
    fs.writeFileSync(at('go'), 'go')
    await board.start()
    type Chat = { items?: { request_id?: string; reply?: string }[] }
    const chat = async () =>
      (await (await fetch(`${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat
    const replied = async (id: string) =>
      (await chat()).items?.some((one) => one.request_id === id && one.reply === answer) === true
    expect(await until(() => replied(first))).toBe(true)
    expect((await send(second, 'Still listening?')).status).toBe(200)
    expect(await until(() => replied(second))).toBe(true)
  } finally {
    host.kill('SIGKILL')
    await host.exited
  }
}, 60_000)

test('a woken leaving host told to end still leaves the board', async () => {
  const { Database } = await import('bun:sqlite')
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Leaving')).session.id as string
  const at = (n: string) => path.join(board.dir, n), seen = at('seen'), go = at('go')
  const q = '00000000-0001-7aaa-8000-0000000000b1', ans = 'The kept answer was delivered.'
  const sid = '12121212-1212-4212-8212-121212121212'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'; import { createInterface } from 'node:readline'",
    `const p=(o)=>console.log(JSON.stringify({...o,session_id:'${sid}'}))`,
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m=JSON.parse(line); if(m.type!=="user") continue',
    'const t=m.message.content.map(x=>x.text??"").join(" ")',
    'p({type:"user",isReplay:true,uuid:m.uuid})',
    'if(t.includes("Choose")){p({type:"result",subtype:"success",result:"Wren"});continue}',
    `fs.writeFileSync(${JSON.stringify(seen)}, 'seen')`,
    `while(!fs.existsSync(${JSON.stringify(go)})) await Bun.sleep(10)`,
    `p({type:"result",subtype:"success",result:${JSON.stringify(ans)}}) }`,
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const agents = at('agents')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let lock: InstanceType<typeof Database> | null = null, woken = 0
  try {
    let binding = ''
    expect(await until(() => {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((n) => n.endsWith('.binding')) : []
      if (names.length === 1) binding = path.join(agents, names[0]!)
      return binding !== ''
    }, 25_000)).toBe(true)
    await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(
        { kind: 'sketch_notify', text: 'Do it.', include_sketch: false, request_id: q }) })
    expect(await until(() => fs.existsSync(seen), 15_000)).toBe(true)
    lock = new Database(at(`sessions/${session}/board.sqlite`))
    for (let i = 0; i < 300; i++) try { lock.exec('BEGIN IMMEDIATE'); break } catch {
      await Bun.sleep(10) }
    fs.writeFileSync(go, 'go')
    expect(await until(() => work_seen(work_kept_file(binding)).read()
      .some((x) => x.answer?.message === ans), 15_000)).toBe(true)
    host.kill('SIGHUP')
    const first = `${session}-${host.pid}.log`
    const logs = () => fs.readdirSync(agents).filter((n) => n.endsWith('.log') && n !== first)
    expect(await until(() => logs().some((n) =>
      fs.readFileSync(path.join(agents, n), 'utf8').includes('refused 503')), 20_000)).toBe(true)
    woken = Number(logs()[0]!.slice(session.length + 1, -'.log'.length))
    process.kill(woken, 'SIGTERM')
    expect(await until(() => { try { process.kill(woken, 0); return false } catch { return true } },
      15_000)).toBe(true)
    lock.exec('ROLLBACK'); lock.close(); lock = null
    const item = async () => (await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json())
      .items?.find((x: { request_id?: string }) => x.request_id === q)
    expect(await until(async () => (await item())?.reply === ans, 25_000)).toBe(true)
    expect(await until(() => !fs.existsSync(binding) &&
      !fs.existsSync(work_kept_file(binding)), 10_000)).toBe(true)
  } finally {
    try { lock?.exec('ROLLBACK'); lock?.close() } catch {}; host.kill('SIGKILL')
    if (woken !== 0) try { process.kill(woken, 'SIGKILL') } catch {}
  }
}, 120_000)

test('a woken sleeper keeps its place when the board is briefly unreachable', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Waking')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const ans = 'Answered after the wake.'
  const q = '00000000-0001-7aaa-8000-0000000000b1'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    'const p = (o) => console.log(JSON.stringify({ ...o,',
    "  session_id: '13131313-1313-4313-8313-131313131313' }))",
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line); if (m.type !== "user") continue',
    'p({ type: "user", isReplay: true, uuid: m.uuid })',
    'const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    'p({ type: "result", subtype: "success", result:',
    `  t.includes("Choose") ? "Wren" : ${JSON.stringify(ans)} })`,
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined
  try {
    expect(await until(async () => {
      const members = await board.run('whiteboard-members', '--session', session)
      return (members.listening ?? []).length === 1
    }, 25_000)).toBe(true)
    host.kill('SIGTERM')
    expect(await until(() => fs.readdirSync(at('agents'))
      .some((name) => name.endsWith('.sleep')), 15_000)).toBe(true)
    const server = at('server.json')
    const original = fs.readFileSync(server, 'utf8')
    let fail = true
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url), target = `${board.origin}${url.pathname}${url.search}`
      if (url.pathname === '/api/status') {
        const status = await (await fetch(`${target}?server=1`)).json() as Record<string, unknown>
        return Response.json({ ...status, port: proxy!.port })
      }
      if (url.pathname === '/api/whiteboard/members' && fail) {
        fail = false
        fs.writeFileSync(server, original)
        return new Response(null, { status: 503 })
      }
      const body = request.method === 'GET' ? undefined : await request.text()
      return fetch(target, { method: request.method, headers: request.headers, body })
    } })
    const state = JSON.parse(original) as Record<string, unknown>
    fs.writeFileSync(server, JSON.stringify({ ...state, port: proxy.port }))
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Do the work.', include_sketch: false, request_id: q }),
    })).status).toBe(200)
    type Chat = { items?: { request_id?: string; reply?: string }[] }
    const chat = async () => (await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat
    expect(await until(async () =>
      (await chat()).items?.some((one) => one.request_id === q && one.reply === ans) === true,
    15_000)).toBe(true)
  } finally {
    proxy?.stop(true)
    host.kill('SIGKILL')
  }
}, 90_000)

test('a host leaving while the roster changes still removes its member', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Leaving')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    "const p = (o) => console.log(JSON.stringify({ ...o, session_id:",
    "  '11111111-1111-4111-8111-111111111111' }))",
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line); if (m.type !== "user") continue',
    'p({ type: "user", isReplay: true, uuid: m.uuid })',
    'p({ type: "result", subtype: "success", result: "Wren" })',
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined
  try {
    let binding = '', member = ''
    expect(await until(async () => {
      const names = fs.existsSync(at('agents'))
        ? fs.readdirSync(at('agents')).filter((name) => name.endsWith('.binding')) : []
      if (names.length !== 1) return false
      binding = path.join(at('agents'), names[0]!)
      const members = await board.run('whiteboard-members', '--session', session)
      if ((members.listening ?? []).length !== 1) return false
      member = members.listening[0]
      return true
    }, 25_000)).toBe(true)
    const original = fs.readFileSync(at('server.json'), 'utf8')
    let conflict = true
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url), target = `${board.origin}${url.pathname}${url.search}`
      if (url.pathname === '/api/status') {
        const status = await (await fetch(`${board.origin}/api/status?server=1`)).json() as
          Record<string, unknown>
        return Response.json({ ...status, port: proxy!.port })
      }
      const body = request.method === 'GET' ? undefined : await request.text()
      if (url.pathname === '/api/whiteboard/members' && conflict && body !== undefined &&
        (JSON.parse(body) as { action?: string }).action === 'revoke') {
        conflict = false
        await board.run('whiteboard-join', '--session', session, '--label', 'Other',
          '--out', at('other.binding'))
      }
      return fetch(target, { method: request.method, headers: request.headers, body })
    } })
    const state = JSON.parse(original) as Record<string, unknown>
    fs.writeFileSync(at('server.json'), JSON.stringify({ ...state, port: proxy.port }))
    host.kill('SIGINT')
    expect(await until(() => host.exitCode !== null || host.signalCode !== null, 15_000)).toBe(true)
    const after = await board.run('whiteboard-members', '--session', session)
    expect((after.members ?? []).some((one: { label: string }) => one.label === 'Other'))
      .toBe(true)
    expect((after.members ?? []).some((one: { id: string }) => one.id === member)).toBe(false)
    expect(fs.existsSync(binding)).toBe(false)
    expect(fs.readdirSync(at('agents')).filter((name) => name.endsWith('.sleep'))).toEqual([])
  } finally { proxy?.stop(true); host.kill('SIGKILL') }
}, 90_000)

test('an engine whose host has ended is neither restarted nor written to', async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const { agy_engine } = await import('./agent_host')
  const { AgyBridge } = await import('./agy_bridge')
  const fake = () => {
    const emitter = new EventEmitter()
    const stdout = new PassThrough()
    const stdin = new PassThrough()
    const written: string[] = []
    stdin.on('data', (chunk) => written.push(String(chunk)))
    Object.assign(emitter, {
      stdout, stdin, pid: 424242, exitCode: 0, signalCode: null, kill: () => true,
    })
    return { emitter, stdout, written }
  }
  const user = (uuid: string, text: string) =>
    JSON.stringify({ type: 'user', uuid, message: { content: [{ type: 'text', text }] } })
  const argv = [process.execPath, '-e', 'setInterval(() => {}, 1000)']
  const options = (live: () => boolean) => ({
    argv, cwd: process.cwd(), log_fd: 2, env: process.env,
    read: () => {}, log: () => {}, live,
  })
  let live = true
  const first = fake()
  const gone: (number | null)[] = []
  const bridge = new AgyBridge('x')
  const engine = agy_engine(
    first.emitter as unknown as Parameters<typeof agy_engine>[0],
    bridge,
    options(() => live),
  )
  engine.exits((code) => gone.push(code))
  try {
    first.stdout.write(`${JSON.stringify({ event: 'init', conversation_id: 'conv-1' })}\n`)
    await Bun.sleep(20)
    engine.write(user('u1', 'Hold the turn.'))
    engine.write(JSON.stringify({ type: 'control_request', request_id: 'stop' }))
    engine.write(user('u2', 'Do the second job.'))
    live = false
    first.emitter.emit('close', 0)
    await Bun.sleep(20)
    expect(engine.process as unknown as ReturnType<typeof fake>['emitter']).toBe(first.emitter)
    expect(gone).toEqual([0])

    const dead = fake()
    const sleeping = agy_engine(
      dead.emitter as unknown as Parameters<typeof agy_engine>[0],
      new AgyBridge('x'),
      options(() => false),
    )
    sleeping.write(user('u3', 'Said to an engine whose host has ended.'))
    expect(dead.written).toEqual([])
  } finally {
    if (engine.process !== first.emitter && engine.process.pid !== undefined) {
      try { process.kill(-engine.process.pid, 'SIGKILL') } catch {}
    }
  }
})

function hydrate_fake(at: (name: string) => string) {
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`, "import { createInterface } from 'node:readline'",
    `const p = (o) => console.log(JSON.stringify({ ...o, session_id:` +
      ` '16161616-1616-4616-8616-161616161616' }))`,
    `p({ type: 'system', subtype: 'init' })`,
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line); if (m.type !== "user") continue',
    'p({ type: "user", isReplay: true, uuid: m.uuid })',
    'const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    'p({ type: "result", subtype: "success", result: t.includes("Choose") ? "Wren" : "Done." })',
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
}
test('a host interrupted while hydrating a take leaves a wakeable record', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Hydrating')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const q = '00000000-0001-7aaa-8000-0000000000c1'
  const take = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e56'
  hydrate_fake(at)
  const agents = at('agents'), root = board.origin
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}`,
      TLDRAW_SYNC_DAEMON_GONE_MS: '100' },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined
  let release = () => {}
  try {
    expect(await until(async () => {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((name) => name.endsWith('.binding')) : []
      const members = await board.run('whiteboard-members', '--session', session)
      return names.length === 1 && (members.listening ?? []).length === 1
    }, 25_000)).toBe(true)
    const held = new Promise<void>((resolve) => { release = resolve })
    let asked = false
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url), target = `${root}${url.pathname}${url.search}`
      try {
        if (url.pathname === '/api/status') {
          const status = await (await fetch(`${root}/api/status?server=1`)).json() as
            Record<string, unknown>
          return Response.json({ ...status, port: proxy!.port })
        }
        if (url.pathname === '/api/whiteboard/take/read') {
          asked = true
          await held
          return new Response(null, { status: 503 })
        }
        const body = request.method === 'GET' ? undefined : await request.text()
        return await fetch(target, { method: request.method, headers: request.headers, body })
      } catch {
        return new Response(null, { status: 503 })
      }
    } })
    const file = at('server.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ ...saved, port: proxy.port }))
    expect((await fetch(`${root}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: `Talked while sketching: take ${take}`,
        include_sketch: false, request_id: q }) })).status).toBe(200)
    expect(await until(() => asked, 15_000)).toBe(true)
    await board.run('stop')
    host.kill('SIGINT'); await host.exited
    release()
    const sleeps = fs.readdirSync(agents).filter((name) => name.endsWith('.sleep'))
    expect(sleeps.length).toBe(1)
    expect(JSON.parse(fs.readFileSync(path.join(agents, sleeps[0]!), 'utf8')).leaving).toBe(true)
    expect(fs.readdirSync(agents).some((name) => name.endsWith('.binding'))).toBe(true)
  } finally {
    release(); proxy?.stop(true); host.kill('SIGKILL')
  }
}, 120_000)

test('a second ending signal does not revoke an answer already kept for wake', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Signals')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const q = '00000000-0001-7000-8000-000000000101'
  hydrate_fake(at)
  const agents = at('agents'), root = board.origin
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined
  try {
    expect(await until(async () => {
      const names = fs.existsSync(agents)
        ? fs.readdirSync(agents).filter((name) => name.endsWith('.binding')) : []
      const members = await board.run('whiteboard-members', '--session', session)
      return names.length === 1 && (members.listening ?? []).length === 1
    }, 25_000)).toBe(true)
    let refused = false
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url), target = `${root}${url.pathname}${url.search}`
      try {
        if (url.pathname === '/api/status') {
          const status = await (await fetch(`${root}/api/status?server=1`)).json() as
            Record<string, unknown>
          return Response.json({ ...status, port: proxy!.port })
        }
        if (url.pathname === '/api/whiteboard/ack') {
          refused = true
          return new Response(null, { status: 503 })
        }
        const body = request.method === 'GET' ? undefined : await request.text()
        return await fetch(target, { method: request.method, headers: request.headers, body })
      } catch {
        return new Response(null, { status: 503 })
      }
    } })
    const file = at('server.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ ...saved, port: proxy.port }))
    expect((await fetch(`${root}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Do it.', include_sketch: false, request_id: q }) })).status)
      .toBe(200)
    expect(await until(() => refused, 15_000)).toBe(true)
    host.kill('SIGHUP')
    const sleep_file = () => fs.existsSync(agents)
      ? fs.readdirSync(agents).find((name) => name.endsWith('.sleep')) : undefined
    expect(await until(() => sleep_file() !== undefined, 1_000)).toBe(true)
    host.kill('SIGINT')
    expect(await until(() => host.exitCode !== null || host.signalCode !== null, 15_000)).toBe(true)
    type Chat = { items?: { request_id?: string; state?: string }[] }
    const chat = await (await fetch(`${root}/api/whiteboard/chat?session=${session}`))
      .json() as Chat
    expect(chat.items?.find((one) => one.request_id === q)?.state).not.toBe('failed')
    const after = await board.run('whiteboard-members', '--session', session)
    expect(after.members.some((one: { label: string }) => one.label === 'Wren')).toBe(true)
  } finally {
    proxy?.stop(true)
    host.kill('SIGKILL')
  }
}, 120_000)

test('a woken host whose board folder cannot open keeps its sleep record', async () => {
  const { sleep_file, sleep_write } = await import('../server/agent_sleep')
  const { binding_read } = await import('./whiteboard_file')
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Folder')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const q = '00000000-0001-7000-8000-000000000141'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`, "import { createInterface } from 'node:readline'",
    "const p = (o) => console.log(JSON.stringify({ ...o,",
    "  session_id: '21212121-2121-4121-8121-212121212121' }))",
    'p({ type: "system", subtype: "init" })',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line); if (m.type !== "user") continue',
    '  p({ type: "user", isReplay: true, uuid: m.uuid })',
    '  p({ type: "result", subtype: "success", result: "Wren" })',
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const spawn_host = (adopt?: string) => Bun.spawn(
    [process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host', '--session', session,
     ...(adopt === undefined ? [] : ['--adopt', adopt])], {
      cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  const agents = at('agents'), boards = at('home/boards'), first = spawn_host()
  let second: ReturnType<typeof spawn_host> | undefined
  try {
    expect(await until(async () =>
      ((await board.run('whiteboard-members', '--session', session)).listening ?? []).length === 1,
      25_000)).toBe(true)
    const binding = path.join(agents, fs.readdirSync(agents).find((n) => n.endsWith('.binding'))!)
    const owner = binding_read(binding).owner
    first.kill('SIGKILL'); await first.exited
    work_store(work_kept_file(binding)).write([{ id: q, cut: 1 }])
    sleep_write(binding, { session, member: owner, owner, agent: 'Claude',
      resume: '21212121-2121-4121-8121-212121212121', last_active_ms: Date.now() })
    const named = fs.readdirSync(boards).find((n) => n.endsWith(` (${session})`))!
    fs.rmSync(path.join(boards, named), { recursive: true, force: true })
    fs.chmodSync(boards, 0o500)
    second = spawn_host(sleep_file(binding))
    expect(await until(() => second!.exitCode !== null || second!.signalCode !== null, 15_000))
      .toBe(true)
    const sleeps = fs.readdirSync(agents).filter((n) => n.endsWith('.sleep'))
    expect(sleeps.length).toBe(1)
    expect(JSON.parse(fs.readFileSync(path.join(agents, sleeps[0]!), 'utf8')).resume)
      .toBe('21212121-2121-4121-8121-212121212121')
    expect(work_seen(work_kept_file(binding)).read()).toEqual([{ id: q, cut: 1 }])
  } finally {
    fs.chmodSync(boards, 0o700)
    first.kill('SIGKILL'); second?.kill('SIGKILL')
  }
}, 120_000)

test('a woken leaving host that sleeps when the daemon goes keeps its leaving record', async () => {
  const { binding_read } = await import('./whiteboard_file')
  const { sleep_file, sleep_write } = await import('../server/agent_sleep')
  const previous = process.env.TLDRAW_SYNC_DAEMON_GONE_MS
  process.env.TLDRAW_SYNC_DAEMON_GONE_MS = '100'
  const board = await daemon()
  if (previous === undefined) delete process.env.TLDRAW_SYNC_DAEMON_GONE_MS
  else process.env.TLDRAW_SYNC_DAEMON_GONE_MS = previous
  const session = (await board.run('session-create', '--name', 'LeavingSleep')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  hydrate_fake(at)
  const agents = at('agents'), root = board.origin
  const first = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined
  try {
    expect(await until(async () =>
      ((await board.run('whiteboard-members', '--session', session)).listening ?? []).length === 1,
      25_000)).toBe(true)
    const binding = path.join(agents, fs.readdirSync(agents).find((n) => n.endsWith('.binding'))!)
    const owner = binding_read(binding).owner
    first.kill('SIGKILL')
    await first.exited
    let held = false
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url), target = `${root}${url.pathname}${url.search}`
      try {
        if (url.pathname === '/api/status') {
          const status = await (await fetch(`${root}/api/status?server=1`)).json() as
            Record<string, unknown>
          return Response.json({ ...status, port: proxy!.port })
        }
        if (url.pathname === '/api/whiteboard/chat') {
          held = true
          await new Promise(() => {})
        }
        if (url.pathname === '/api/whiteboard/binding') return new Response(null, { status: 503 })
        const body = request.method === 'GET' ? undefined : await request.text()
        return await fetch(target, { method: request.method, headers: request.headers, body })
      } catch {
        return new Response(null, { status: 503 })
      }
    } })
    const file = at('server.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ ...saved, port: proxy.port }))
    sleep_write(binding, { session, member: owner, owner, agent: 'Claude',
      resume: '17171717-1717-4717-8717-171717171717', last_active_ms: Date.now(),
      leaving: true })
    expect(await until(() => !fs.existsSync(sleep_file(binding)), 15_000)).toBe(true)
    expect(await until(() => held, 25_000)).toBe(true)
    await board.run('stop')
    expect(await until(() => fs.existsSync(sleep_file(binding)), 15_000)).toBe(true)
    expect(JSON.parse(fs.readFileSync(sleep_file(binding), 'utf8')).leaving).toBe(true)
  } finally {
    proxy?.stop(true)
    first.kill('SIGKILL')
  }
}, 120_000)

test('a forward clock correction leaves an active agent host running', async () => {
  const names = [
    'TLDRAW_SYNC_WARM_AGENTS', 'TLDRAW_SYNC_KEPT_AGENTS', 'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS', 'TLDRAW_SYNC_IDLE_TICK_MS',
  ]
  const saved = names.map((name) => process.env[name])
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '600000'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '600000'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '50'
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Clock')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const offset = at('offset')
  const sid = '13131313-1313-4313-8313-131313131313'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    `const p = (o) => console.log(JSON.stringify({ ...o, session_id: '${sid}' }))`,
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line)',
    "  if (m.type !== 'user') continue",
    '  p({ type: "user", isReplay: true, uuid: m.uuid })',
    '  const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    '  const result = t.includes("Choose") ? "Wren" : "Idle."',
    '  p({ type: "result", subtype: "success", result })',
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  fs.writeFileSync(offset, '0')
  fs.writeFileSync(at('clock.mjs'), [
    "import fs from 'node:fs'",
    'const real = Date.now.bind(Date)',
    `Date.now = () => real() + Number(fs.readFileSync(${JSON.stringify(offset)}, 'utf8'))`,
  ].join('\n'))
  const host = Bun.spawn(
    [process.execPath, '--preload', at('clock.mjs'), path.join(import.meta.dir, 'main.ts'),
     'agent-host', '--session', session, '--agent', 'Claude'],
    { cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  try {
    const agents = at('agents')
    expect(await until(async () => {
      const names = fs.existsSync(agents) ? fs.readdirSync(agents) : []
      const members = await board.run('whiteboard-members', '--session', session)
      return names.some((name) => name.endsWith('.binding')) && members.listening?.length === 1
    }, 15_000)).toBe(true)
    const binding = path.join(agents, fs.readdirSync(agents).find((n) => n.endsWith('.binding'))!)
    await Bun.sleep(300)
    fs.writeFileSync(offset, String(2 * 60 * 60 * 1000))
    await Bun.sleep(1_000)
    expect(fs.existsSync(binding)).toBe(true)
    expect(fs.readdirSync(agents).some((name) => name.endsWith('.sleep'))).toBe(false)
    expect(host.exitCode).toBeNull()
  } finally {
    host.kill('SIGKILL')
    await host.exited
    for (const [index, name] of names.entries()) {
      if (saved[index] === undefined) delete process.env[name]
      else process.env[name] = saved[index]
    }
  }
}, 60_000)

test('a leaving host without a resume id delivers its owed answer once', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'NoResume')).session.id as string
  const at = (n: string) => path.join(board.dir, n), answer = 'Finished before the host ended.'
  const request = '00000000-0001-7aaa-8000-000000000201'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`, "import { createInterface } from 'node:readline'",
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line)', "if (m.type !== 'user') continue",
    "console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    'const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    "console.log(JSON.stringify({ type: 'result', subtype: 'success',",
    `result: t.includes('Choose') ? 'Wren' : ${JSON.stringify(answer)} }))`, '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
      env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined, refuse = true
  try {
    const agents = at('agents')
    expect(await until(async () =>
      (await board.run('whiteboard-members', '--session', session)).listening?.length === 1,
    25_000)).toBe(true)
    const binding = path.join(agents,
      fs.readdirSync(agents).find((name) => name.endsWith('.binding'))!)
    const work = work_kept_file(binding)
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(incoming) {
      const url = new URL(incoming.url)
      if (url.pathname === '/api/status') {
        const status = await (await fetch(`${board.origin}${url.pathname}${url.search}`))
          .json() as Record<string, unknown>
        return Response.json({ ...status, port: proxy!.port })
      }
      if (url.pathname === '/api/whiteboard/ack' && refuse) {
        return new Response(null, { status: 503 })
      }
      const body = incoming.method === 'GET' ? undefined : await incoming.text()
      return fetch(`${board.origin}${url.pathname}${url.search}`,
        { method: incoming.method, headers: incoming.headers, body })
    } })
    const state = JSON.parse(fs.readFileSync(at('server.json'), 'utf8')) as Record<string, unknown>
    fs.writeFileSync(at('server.json'), JSON.stringify({ ...state, port: proxy.port }))
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Finish.', include_sketch: false, request_id: request }) }))
      .status).toBe(200)
    expect(await until(() => work_seen(work).read()
      .some((one) => one.answer?.message === answer))).toBe(true)
    host.kill('SIGHUP')
    await host.exited
    refuse = false
    type Chat = { items?: { request_id?: string; reply?: string }[] }
    expect(await until(async () => ((await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat)
      .items?.some((one) => one.request_id === request && one.reply === answer) === true, 25_000))
      .toBe(true)
    expect(await until(() => !fs.existsSync(binding) && !fs.existsSync(work), 10_000)).toBe(true)
  } finally {
    proxy?.stop(true)
    host.kill('SIGKILL')
    await host.exited
  }
}, 60_000)

test('an answer still reaches the board when server.json has a second name', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Linked')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const answer = 'The answer while the state file has a second name.'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    "const p = (o) => console.log(JSON.stringify({ ...o,",
    "  session_id: '88888888-8888-4888-8888-888888888888' }))",
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line); if (m.type !== "user") continue',
    'p({ type: "user", isReplay: true, uuid: m.uuid })',
    'const t = m.message.content.map((part) => part.text ?? "").join(" ")',
    'p({ type: "result", subtype: "success", result:',
    `  t.includes('Choose') ? 'Wren' : ${JSON.stringify(answer)} })`,
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let second = ''
  try {
    expect(await until(async () =>
      ((await board.run('whiteboard-members', '--session', session)).listening ?? []).length === 1,
      40_000)).toBe(true)
    const boards = at('home/boards')
    const folder = path.join(boards,
      fs.readdirSync(boards).find((name) => name.endsWith(` (${session})`))!)
    second = path.join(folder, 'server-link')
    fs.linkSync(at('server.json'), second)
    const request = '00000000-0001-7aaa-8000-0000000000c1'
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'sketch_notify', text: 'Say it.', include_sketch: false,
        request_id: request }) })).status).toBe(200)
    type Chat = { items?: { request_id?: string; reply?: string }[] }
    const item = async () => ((await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as Chat)
      .items?.find((one) => one.request_id === request)
    expect(await until(async () => (await item())?.reply === answer, 20_000)).toBe(true)
  } finally {
    if (second !== '' && fs.existsSync(second)) fs.unlinkSync(second)
    host.kill('SIGKILL')
    await host.exited
  }
}, 120_000)
test('a cold leaving host runs the request its person chose to run again', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Again')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const request = '00000000-0001-7aaa-8000-000000000311'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`, "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'", 'let first = true',
    'for await (const line of createInterface({ input: process.stdin })) {',
    'const m = JSON.parse(line)', "if (m.type !== 'user') continue",
    "console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    "const t = m.message.content.map((part) => part.text ?? '').join(' ')",
    "if (t.includes('Choose')) {",
    "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Wren' }));",
    '  continue', '}',
    'if (first) { first = false',
    `  fs.writeFileSync(${JSON.stringify(at('seen'))}, 'seen')`,
    `  while (!fs.existsSync(${JSON.stringify(at('go'))})) await Bun.sleep(10) }`,
    "console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Ran it.' }))",
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const agents = at('agents')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let woken = 0
  try {
    expect(await until(async () =>
      (await board.run('whiteboard-members', '--session', session)).listening?.length === 1,
    25_000)).toBe(true)
    const binding = path.join(agents,
      fs.readdirSync(agents).find((name) => name.endsWith('.binding'))!)
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Make the report.', include_sketch: false,
        request_id: request }) })).status).toBe(200)
    expect(await until(() => fs.existsSync(at('seen')))).toBe(true)
    host.kill('SIGHUP'); await host.exited
    const firstLog = `${session}-${host.pid}.log`
    const otherLogs = () => fs.existsSync(agents)
      ? fs.readdirSync(agents).filter((name) => name.endsWith('.log') && name !== firstLog) : []
    expect(await until(async () => otherLogs().length === 1 &&
      (await board.run('whiteboard-members', '--session', session)).listening?.length === 1,
    25_000)).toBe(true)
    woken = Number(otherLogs()[0]!.slice(session.length + 1, -'.log'.length))
    type Item = { id: string; request_id?: string; reply?: string; question?: { key: string } }
    const item = async () => ((await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as { items?: Item[] })
      .items?.find((one) => one.request_id === request)
    expect(await until(async () => (await item())?.question?.key !== undefined, 15_000)).toBe(true)
    const shown = (await item())!
    const route = `${board.origin}/api/whiteboard/event/choose?session=${session}`
    const chosen = await fetch(route, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        id: shown.id, key: shown.question!.key, choice: 1 }) })
    expect(chosen.status).toBe(200)
    fs.writeFileSync(at('go'), 'go')
    expect(await until(async () => (await item())?.reply === 'Ran it.', 15_000)).toBe(true)
    expect(await until(() =>
      !fs.existsSync(binding) && !fs.existsSync(work_kept_file(binding)), 10_000)).toBe(true)
  } finally {
    host.kill('SIGKILL')
    if (woken > 0) try { process.kill(woken, 'SIGKILL') } catch {}
  }
}, 90_000)

test('a chat that answers with an error does not make the host ask in a tight loop', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Chatty')).session.id as string
  fs.writeFileSync(path.join(board.dir, 'claude'), [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    "const sid = '44444444-4444-4444-4444-444444444444'",
    'const p = (o) => console.log(JSON.stringify({ ...o, session_id: sid }))',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const m = JSON.parse(line); if (m.type !== "user") continue',
    '  p({ type: "user", isReplay: true, uuid: m.uuid })',
    '  p({ type: "result", subtype: "success", result: "Wren" })',
    '}',
  ].join('\n'), { mode: 0o700 })
  const config = path.join(board.dir, 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  fs.writeFileSync(path.join(config, 'agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const origin = board.origin
  const file = path.join(board.dir, 'server.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
      env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let asked = 0
  let proxy: ReturnType<typeof Bun.serve> | undefined
  try {
    expect(await until(async () =>
      (await board.run('whiteboard-members', '--session', session)).listening?.length === 1,
    30_000)).toBe(true)
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        const status = (await (await fetch(`${origin}${url.pathname}${url.search}`))
          .json()) as Record<string, unknown>
        return Response.json({ ...status, port: proxy!.port })
      }
      if (url.pathname === '/api/whiteboard/chat') {
        asked += 1
        return fetch(`${origin}${url.pathname}?session=ffffffffffffffff`)
      }
      const body = request.method === 'GET' ? undefined : await request.text()
      return fetch(`${origin}${url.pathname}${url.search}`,
        { method: request.method, headers: request.headers, body })
    } })
    fs.writeFileSync(file, JSON.stringify({ ...state, port: proxy.port }))
    expect(await until(() => asked >= 2, 20_000)).toBe(true)
    asked = 0
    await Bun.sleep(1_200)
    expect(asked <= 50).toBe(true)
    expect(host.exitCode).toBeNull()
  } finally {
    fs.writeFileSync(file, JSON.stringify(state))
    proxy?.stop(true)
    host.kill('SIGKILL')
    await host.exited
  }
}, 60_000)

test('a host whose leave is briefly refused is woken to clear its place', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'RefusedLeave')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  hydrate_fake(at)
  const agents = at('agents'), root = board.origin
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
    '--session', session, '--agent', 'Claude'], { cwd: process.cwd(),
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  let proxy: ReturnType<typeof Bun.serve> | undefined, refused = false
  const woken: number[] = []
  try {
    let member = ''
    expect(await until(async () => {
      const members = await board.run('whiteboard-members', '--session', session)
      if ((members.listening ?? []).length !== 1) return false
      member = members.listening[0]
      return true
    }, 25_000)).toBe(true)
    const binding = path.join(agents,
      fs.readdirSync(agents).find((name) => name.endsWith('.binding'))!)
    const work = work_kept_file(binding)
    proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url), target = `${root}${url.pathname}${url.search}`
      if (url.pathname === '/api/status') {
        const status = await (await fetch(`${root}/api/status?server=1`)).json() as
          Record<string, unknown>
        return Response.json({ ...status, port: proxy!.port })
      }
      const body = request.method === 'GET' ? undefined : await request.text()
      if (url.pathname === '/api/whiteboard/members' && body !== undefined &&
        (JSON.parse(body) as { action?: string }).action === 'revoke' && !refused) {
        refused = true
        return new Response(null, { status: 503 })
      }
      return fetch(target, { method: request.method, headers: request.headers, body })
    } })
    const file = at('server.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ ...saved, port: proxy.port }))
    const request = '00000000-0001-7aaa-8000-000000000331'
    expect((await fetch(`${root}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Answer this.', include_sketch: false,
        request_id: request }) })).status).toBe(200)
    expect(await until(async () => {
      const chat = (await (await fetch(
        `${root}/api/whiteboard/chat?session=${session}`)).json()) as {
        items?: { request_id?: string; reply?: string }[]
      }
      return chat.items?.some((one) => one.request_id === request &&
        one.reply === 'Done.') === true && work_seen(work).read().length === 0
    })).toBe(true)
    host.kill('SIGINT')
    expect(await until(() => host.exitCode !== null || host.signalCode !== null)).toBe(true)
    expect(await until(() => refused)).toBe(true)
    const logs = () => fs.readdirSync(agents).filter((name) => name.endsWith('.log') &&
      name !== `${session}-${host.pid}.log`)
    expect(await until(() => logs().length === 1, 20_000)).toBe(true)
    for (const name of logs()) woken.push(Number(name.slice(session.length + 1, -'.log'.length)))
    expect(await until(() => !fs.existsSync(binding) && !fs.existsSync(work), 15_000)).toBe(true)
    const after = await board.run('whiteboard-members', '--session', session)
    expect(after.members.some((one: { id: string }) => one.id === member)).toBe(false)
  } finally {
    proxy?.stop(true)
    host.kill('SIGKILL')
    for (const pid of woken) try { process.kill(pid, 'SIGKILL') } catch {}
  }
}, 120_000)

const linked_fake = [
  `#!${process.execPath}`,
  "import fs from 'node:fs'; import { createInterface } from 'node:readline'",
  "if (process.argv.includes('--version')) { console.log('2.0.0'); process.exit(0) }",
  "fs.appendFileSync(process.env.CWD_LOG, process.cwd() + '\\n')",
  'for await (const line of createInterface({ input: process.stdin })) {',
  "  const m = JSON.parse(line); if (m.type !== 'user') continue",
  "  console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
  "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Wren' }))",
  '}',
].join('\n')

test('a drawer never starts where the boards folder became a link', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Linked')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const cwds = at('cwds.txt')
  fs.writeFileSync(at('claude'), linked_fake, { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\ndrawer = "haiku"\n')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'),
    'agent-host', '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir, CWD_LOG: cwds,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` } })
  try {
    const agents = at('agents')
    expect(await until(() => fs.existsSync(cwds) && fs.readdirSync(agents)
      .some((name) => name.endsWith('.drawer')))).toBe(true)
    const boards = path.join(board.dir, 'home', 'boards')
    const itemName = fs.readdirSync(boards).find((entry) => entry.endsWith(` (${session})`))!
    fs.mkdirSync(at('outside'))
    fs.renameSync(boards, `${boards}-away`)
    fs.symlinkSync(at('outside'), boards, 'dir')
    fs.mkdirSync(path.join(at('outside'), itemName))
    const handed = JSON.parse(fs.readFileSync(path.join(agents, fs.readdirSync(agents)
      .find((n) => n.endsWith('.drawer'))!), 'utf8')) as { port: number; token: string }
    const said = await fetch(`http://127.0.0.1:${handed.port}/draw`, {
      method: 'POST',
      headers: { authorization: `Bearer ${handed.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Draw a box.', wait: false }),
    }).catch(() => null)
    expect((await said?.json().catch(() => null) as { code?: string } | null)?.code)
      .toBe('handed_up')
    await Bun.sleep(1_000)
    const started = fs.readFileSync(cwds, 'utf8').trim().split('\n').filter(Boolean)
    expect(started.length).toBeGreaterThan(0)
    expect(started.every((line) => line.startsWith(boards))).toBe(true)
  } finally {
    host.kill('SIGKILL')
    await host.exited
  }
}, 60_000)

test('a woken leaving host fails its run when its board folder is gone', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'LostFolder')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  const seen = at('seen'), request = '00000000-0001-7aaa-8000-000000000701'
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    'for await (const line of createInterface({ input: process.stdin })) {',
    "  const m = JSON.parse(line); if (m.type !== 'user') continue",
    "  console.log(JSON.stringify({ type: 'user', isReplay: true, uuid: m.uuid }))",
    "  const t = m.message.content.map((part) => part.text ?? '').join(' ')",
    "  if (t.includes('Choose')) {",
    "    console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Wren' }))",
    '    continue',
    '  }',
    `  fs.writeFileSync(${JSON.stringify(seen)}, 'seen')`,
    `  while (!fs.existsSync(${JSON.stringify(at('go'))})) await Bun.sleep(10)`,
    "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Ran it.' }))",
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n')
  const agents = at('agents')
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'),
    'agent-host', '--session', session, '--agent', 'Claude'], {
    cwd: process.cwd(), stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
      XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` } })
  let woken = 0
  try {
    expect(await until(async () =>
      (await board.run('whiteboard-members', '--session', session)).listening?.length === 1,
    40_000)).toBe(true)
    const binding = path.join(agents,
      fs.readdirSync(agents).find((name) => name.endsWith('.binding'))!)
    expect((await fetch(`${board.origin}/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', text: 'Make the report.', include_sketch: false,
        request_id: request }) })).status).toBe(200)
    expect(await until(() => fs.existsSync(seen))).toBe(true)
    host.kill('SIGHUP'); await host.exited
    type Item = { id: string; request_id?: string; state?: string; question?: { key: string } }
    const item = async () => ((await (await fetch(
      `${board.origin}/api/whiteboard/chat?session=${session}`)).json()) as { items?: Item[] })
      .items?.find((one) => one.request_id === request)
    expect(await until(async () => (await item())?.question?.key !== undefined, 40_000)).toBe(true)
    const other = () => fs.readdirSync(agents).filter((name) =>
      name.endsWith('.log') && name !== `${session}-${host.pid}.log`)
    expect(await until(() => other().length === 1, 40_000)).toBe(true)
    woken = Number(other()[0]!.slice(session.length + 1, -'.log'.length))
    const { context_home } = await import('./context_files')
    const boards = path.join(context_home(board.dir, path.join(board.dir, 'own')), 'boards')
    const named = fs.readdirSync(boards).find((name) => name.endsWith(` (${session})`))!
    fs.renameSync(path.join(boards, named), path.join(boards, 'moved-away'))
    const shown = (await item())!
    expect((await fetch(`${board.origin}/api/whiteboard/event/choose?session=${session}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        id: shown.id, key: shown.question!.key, choice: 1 }) })).status).toBe(200)
    fs.writeFileSync(at('go'), 'go')
    expect(await until(async () => (await item())?.state === 'failed', 30_000)).toBe(true)
    expect(await until(() => !fs.existsSync(binding), 20_000)).toBe(true)
  } finally {
    host.kill('SIGKILL')
    if (woken > 0) try { process.kill(woken, 'SIGKILL') } catch {}
  }
}, 120_000)

async function member_board_hold(session: string) {
  const { createServer } = await import('node:http')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  let release = () => {}
  let arrived = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const list_seen = new Promise<void>((resolve) => { arrived = resolve })
  let port = 0
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (!url.pathname.startsWith('/api/whiteboard/members')) {
      res.end(JSON.stringify(url.pathname.startsWith('/api/status') ? {
        app: 'tldraw-sync', pid: process.pid, port, protocol: whiteboard_protocol,
        draw_url: `http://127.0.0.1:${port}/`, stage_url: `http://127.0.0.1:${port}/`,
        stage_connected: true, session: null, native_only: true,
      } : { sessions: [] }))
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    if (JSON.parse(body).action === 'list') {
      arrived()
      await gate
      res.end(JSON.stringify({ members: [], listening: [], revision: 'a'.repeat(64) }))
      return
    }
    res.end(JSON.stringify({
      session, owner: 'm-0123456789abcdef-1', token: 'b'.repeat(64),
    }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  return {
    port,
    list_seen,
    release: () => release(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

test('a host whose binding cannot be written tells the person to check', async () => {
  const { directory_create, cleanup } = cli_harness()
  const dir = directory_create()
  const session = '0123456789abcdef'
  const board = await member_board_hold(session)
  const fake = path.join(dir, 'claude')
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
  const config = path.join(dir, 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  fs.writeFileSync(
    path.join(config, 'agents.toml'),
    '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "~"\n',
  )
  fs.writeFileSync(path.join(dir, 'server.json'),
    JSON.stringify({ pid: process.pid, port: board.port }))
  fs.writeFileSync(path.join(dir, 'whiteboard.key'), 'c'.repeat(64), { mode: 0o600 })
  const child = Bun.spawn(
    [process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
     '--session', session, '--agent', 'Claude'],
    {
      cwd: process.cwd(),
      env: { ...process.env, BOARD_DATA_DIR: dir, TMPDIR: dir,
        XDG_CONFIG_HOME: dir, PATH: `${dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    },
  )
  const agents = path.join(dir, 'agents')
  try {
    await board.list_seen
    for (let i = 0; i < 600 && !(fs.existsSync(agents) &&
      fs.readdirSync(agents).some((name) => name.endsWith('.log'))); i++) await Bun.sleep(5)
    fs.chmodSync(agents, 0o500)
    board.release()
    const code = await child.exited
    const stderr = await new Response(child.stderr).text()
    const log_name = fs.readdirSync(agents).find((name) => name.endsWith('.log'))!
    const log = fs.readFileSync(path.join(agents, log_name), 'utf8')
    expect(code).toBe(1)
    expect(log).toContain('binding_install_failed')
    expect(stderr).toContain('Member created on')
    expect(stderr).toContain('whiteboard-members')
  } finally {
    board.release()
    child.kill('SIGKILL')
    if (fs.existsSync(agents)) fs.chmodSync(agents, 0o700)
    await board.close()
    await cleanup()
  }
})

test('a run take retries after a temporary storage failure', async () => {
  const board = await daemon()
  const session = (await board.run('session-create', '--name', 'Retry')).session.id as string
  const at = (name: string) => path.join(board.dir, name)
  fs.writeFileSync(at('claude'), [
    `#!${process.execPath}`,
    "import { createInterface } from 'node:readline'",
    "const sid = '77777777-7777-4777-8777-777777777777'",
    "const print = (value) => console.log(JSON.stringify({ ...value, session_id: sid }))",
    'for await (const line of createInterface({ input: process.stdin })) {',
    "const m = JSON.parse(line); if (m.type !== 'user') continue",
    "print({ type: 'user', isReplay: true, uuid: m.uuid })",
    "const text = m.message.content.map((part) => part.text ?? '').join(' ')",
    "if (text.includes('Choose a name')) {",
    "print({ type: 'result', subtype: 'success', result: 'Wren' }); continue }",
    '}',
  ].join('\n'), { mode: 0o700 })
  fs.mkdirSync(at('tldraw-sync'), { recursive: true })
  fs.writeFileSync(at('tldraw-sync/agents.toml'),
    '[Claude]\nstart="claude"\npermissions="never-ask"\nfolder="~"\n')
  const take = '00000000-0001-7aaa-8000-000000000300', root = board.origin
  let proxy: ReturnType<typeof Bun.serve> | undefined
  let run_posts = 0
  let failed = false
  try {
    proxy = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        const target = `${root}${url.pathname}${url.search}`
        try {
          const body = request.method === 'GET' ? undefined : await request.text()
          const forward = () => fetch(target, {
            method: request.method, headers: request.headers, body,
          })
          if (url.pathname === '/api/status') {
            const status = await (await fetch(target)).json() as Record<string, unknown>
            return Response.json({ ...status, port: proxy!.port })
          }
          if (url.pathname === '/api/whiteboard/run' && request.method === 'POST') {
            run_posts += 1
            if (!failed) {
              failed = true
              return Response.json({ code: 'storage_failure' }, { status: 503 })
            }
          }
          return await forward()
        } catch {
          return new Response(null, { status: 503 })
        }
      },
    })
    const file = at('server.json'), state = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(state), port: proxy.port }))
    const host = Bun.spawn([process.execPath, path.join(import.meta.dir, 'main.ts'), 'agent-host',
      '--session', session, '--agent', 'Claude', '--take', take], {
      cwd: process.cwd(), env: { ...process.env, BOARD_DATA_DIR: board.dir, TMPDIR: board.dir,
        XDG_CONFIG_HOME: board.dir, PATH: `${board.dir}:${process.env.PATH}` },
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    try {
      expect(await until(() => run_posts >= 2, 10_000)).toBe(true)
    } finally {
      host.kill('SIGKILL')
      await host.exited
    }
  } finally {
    proxy?.stop(true)
  }
}, 60_000)

test('a helper report carrying the machine key is screened before posting', async () => {
  const os = await import('node:os')
  const host = await import('./agent_host')
  const { helpers_valid } = await import('../shared/agent_helpers')
  const { private_credential_refusal } = await import('./whiteboard_scope')
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helper-screen-')))
  const key = 'e'.repeat(64)
  const prior = process.env.BOARD_DATA_DIR
  fs.writeFileSync(path.join(dir, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = dir
  try {
    expect(typeof host.helpers_report_screened).toBe('function')
    const secret = Buffer.from(key, 'hex').toString('base64')
    const report = host.helpers_report_screened(
      [{ id: 't1', text: `Checking ${secret}`, since_ms: 0 }],
      null,
    )
    expect(helpers_valid(report)).toBe(true)
    expect(report.text).toBe(private_credential_refusal)
    expect(JSON.stringify(report)).not.toContain(secret)
    const plain = host.helpers_report_screened(
      [{ id: 't2', text: 'Drafting the vision', since_ms: 0 }],
      null,
    )
    expect(plain.text).toBe('Drafting the vision')
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a colored binding record in a helper description is refused', async () => {
  const os = await import('node:os')
  const util = await import('node:util')
  const host = await import('./agent_host')
  const { helpers_valid } = await import('../shared/agent_helpers')
  const { private_credential_refusal } = await import('./whiteboard_scope')
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'helper-color-')))
  const prior = process.env.BOARD_DATA_DIR
  fs.writeFileSync(path.join(dir, 'whiteboard.key'), 'e'.repeat(64), { mode: 0o600 })
  process.env.BOARD_DATA_DIR = dir
  try {
    const binding = {
      session: '0123456789abcdef',
      owner: 'reviewer',
      token: 'a'.repeat(64),
      generation: undefined,
    }
    const colored = host.helpers_report_screened(
      [{ id: 't1', text: util.inspect(binding, { colors: true }), since_ms: 0 }],
      null,
    )
    expect(helpers_valid(colored)).toBe(true)
    expect(colored.text).toBe(private_credential_refusal)
    expect(JSON.stringify(colored)).not.toContain('0123456789abcdef')
    const plain = host.helpers_report_screened(
      [{ id: 't2', text: util.inspect(binding), since_ms: 0 }],
      null,
    )
    expect(plain.text).toBe(private_credential_refusal)
    const kept = host.helpers_report_screened(
      [{ id: 't3', text: 'Drafting the vision', since_ms: 0 }],
      null,
    )
    expect(kept.text).toBe('Drafting the vision')
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
