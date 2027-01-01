import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { server_state_claim, server_state_read, server_state_release } from './server_state'

test('a claim left under this process number is stale, and a live holder keeps its own', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-'))
  const file = path.join(directory, 'server.json')

  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port: 7357 }))
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'claimed',
    })
    expect(server_state_read(directory)).toEqual({ pid: process.pid, port: 7358 })
    server_state_release(directory)
    expect(fs.existsSync(file)).toBe(false)

    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, port: 7357 }))
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'held',
      state: { pid: process.ppid, port: 7357 },
    })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

const { spawn } = await import('node:child_process')
const { board_find } = await import('../cli/board_client')
const { port_any } = await import('../cli/board_process')

const main = path.resolve(import.meta.dir, '..', 'cli', 'main.ts')
const keeper_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-parent-'))
const keeper = spawn(process.execPath, [main, 'serve', '--port', '7359'], {
  env: { ...process.env, BOARD_DATA_DIR: keeper_dir }, stdio: 'ignore', detached: true })
keeper.unref(); keeper.kill('SIGSTOP')
if (keeper.pid !== undefined) {
  Object.defineProperty(process, 'ppid', { value: keeper.pid })
  await new Promise((resolve) => setTimeout(resolve, 100))
}
afterAll(() => {
  keeper.kill('SIGKILL'); fs.rmSync(keeper_dir, { recursive: true, force: true })
})

function spawned(child: ReturnType<typeof spawn>): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', () => {
      if (child.pid === undefined) reject(new Error('a spawned process has a pid'))
      else resolve(child.pid)
    })
  })
}

async function exited(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve) => child.once('exit', () => resolve()))
}

test('only a live Yink board holds a claim', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-owner-'))
  const file = path.join(directory, 'server.json')
  const other = spawn('sleep', ['60'], { stdio: 'ignore' })
  const other_started = spawned(other)
  const link = path.join(directory, 'yink')
  fs.symlinkSync(main, link)
  const yink = spawn(process.execPath, [link, 'serve', '--port', '7360'], {
    env: { ...process.env, BOARD_DATA_DIR: directory }, stdio: 'ignore', detached: true,
  })
  const yink_started = spawned(yink)

  try {
    const other_pid = await other_started
    const port = await port_any()
    fs.writeFileSync(file, JSON.stringify({ pid: other_pid, port }))
    expect(await board_find(directory)).toEqual({ kind: 'not_running' })
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'claimed',
    })
    server_state_release(directory)

    const yink_pid = await yink_started
    yink.kill('SIGSTOP')
    await new Promise((resolve) => setTimeout(resolve, 100))
    fs.writeFileSync(file, JSON.stringify({ pid: yink_pid, port }))
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'held',
      state: { pid: yink_pid, port },
    })
    expect(await board_find(directory)).toEqual({
      kind: 'not_responding',
      state: { pid: yink_pid, port },
    })
  } finally {
    other.kill('SIGKILL')
    yink.kill('SIGKILL')
    await exited(other)
    await exited(yink)
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a server state reached by a link or a second name is refused', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-state-link-')))
  const directory = path.join(root, 'data')
  const outside = path.join(root, 'outside')
  const state = { pid: process.pid, port: 7357 }
  try {
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.mkdirSync(outside, { mode: 0o700 })
    const target = path.join(outside, 'state.json')
    fs.writeFileSync(target, JSON.stringify(state), { mode: 0o600 })
    fs.symlinkSync(target, path.join(directory, 'server.json'))
    const linked = server_state_read(directory)

    fs.rmSync(path.join(directory, 'server.json'), { force: true })
    fs.writeFileSync(target, JSON.stringify(state), { mode: 0o600 })
    fs.linkSync(target, path.join(directory, 'server.json'))
    const second_named = server_state_read(directory)

    expect([linked, second_named]).toEqual([null, null])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('two boards starting together leave one claim', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'server-state-race-'))
  const at = (name: string) => path.join(directory, name)
  const module_file = path.join(import.meta.dir, 'server_state.ts')
  fs.writeFileSync(at('yink.mjs'), `
    import fs from 'node:fs'
    const { server_state_claim } = await import(${JSON.stringify(module_file)})
    const dir = ${JSON.stringify(directory)}
    const cell = new Int32Array(new SharedArrayBuffer(4))
    const wait = (name) => {
      while (!fs.existsSync(dir + '/' + name)) Atomics.wait(cell, 0, 0, 2)
    }
    const write = fs.writeFileSync
    let paused = false
    fs.writeFileSync = (file, data, options) => {
      if (!paused && String(file).endsWith('server.json') && options?.flag === 'wx') {
        paused = true
        const descriptor = fs.openSync(String(file), 'wx', 0o600)
        write(dir + '/.opened', '')
        wait('.go')
        write(descriptor, data)
        fs.closeSync(descriptor)
        return
      }
      return write(file, data, options)
    }
    const claim = server_state_claim(dir, { pid: process.pid, port: 7358 })
    write(dir + '/.result', JSON.stringify(claim))
    wait('.stop')
  `)
  const child = Bun.spawn([process.execPath, at('yink.mjs'), 'serve'], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'inherit',
  })
  try {
    for (let tries = 0; tries < 2000 && !fs.existsSync(at('.result')) &&
      !fs.existsSync(at('.opened')); tries += 1) await Bun.sleep(2)
    expect(fs.existsSync(at('.result')) || fs.existsSync(at('.opened'))).toBe(true)
    const parent = server_state_claim(directory, { pid: process.pid, port: 7359 })
    fs.writeFileSync(at('.go'), '')
    for (let tries = 0; tries < 2000 && !fs.existsSync(at('.result')); tries += 1) {
      await Bun.sleep(2)
    }
    expect(fs.existsSync(at('.result'))).toBe(true)
    const child_claim = JSON.parse(fs.readFileSync(at('.result'), 'utf8')) as { kind: string }
    const claimed = [parent.kind, child_claim.kind].filter((kind) => kind === 'claimed')
    expect(claimed).toHaveLength(1)
  } finally {
    fs.writeFileSync(at('.go'), '')
    fs.writeFileSync(at('.stop'), '')
    child.kill()
    await child.exited
    fs.rmSync(directory, { recursive: true, force: true })
  }
}, 20_000)

test('a stale symbolic link at the server state is taken over', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-state-claim-link-')))
  const directory = path.join(root, 'data')
  const outside = path.join(root, 'outside')
  try {
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.mkdirSync(outside, { mode: 0o700 })
    const target = path.join(outside, 'state.json')
    const holder = JSON.stringify({ pid: 799999, port: 7357 })
    fs.writeFileSync(target, holder, { mode: 0o600 })
    fs.symlinkSync(target, path.join(directory, 'server.json'))
    let result: unknown
    try {
      result = server_state_claim(directory, { pid: process.pid, port: 7358 })
    } catch (error) {
      result = error
    }
    expect(result).toEqual({ kind: 'claimed' })
    expect(server_state_read(directory)).toEqual({ pid: process.pid, port: 7358 })
    expect(fs.readFileSync(target, 'utf8')).toBe(holder)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
