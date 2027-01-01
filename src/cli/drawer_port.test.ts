import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  port_answer_read,
  port_ask,
  port_file,
  port_read,
  port_write,
  drawer_system,
  type PortAnswer,
} from './drawer_port'

const ports: http.Server[] = []
afterEach(() => ports.splice(0).forEach((server) => server.close()))

async function port_open(token: string): Promise<{ port: number; token: string }> {
  const server = http.createServer((request, response) => {
    void port_answer_read(request, token).then((asked) => {
      if ('status' in asked) return port_write(response, asked.status, asked.body)

      const answer: PortAnswer = asked.wait
        ? { code: 'drawn', answer: `Drew: ${asked.text}` }
        : { code: 'handed', answer: 'The drawer has it.' }
      port_write(response, 200, answer)
    })
  })
  ports.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, token }
}

test('an agent hands its drawer a drawing through the port and reads what it drew', async () => {
  const drawer = await port_open('word')
  expect(await port_ask(drawer, 'three cards in a row', 5)).toEqual({
    code: 'drawn',
    answer: 'Drew: three cards in a row',
  })
  expect(await port_ask(drawer, 'three cards in a row', null)).toEqual({
    code: 'handed',
    answer: 'The drawer has it.',
  })
})

test('the port turns away a caller without its word, and words that are none', async () => {
  const drawer = await port_open('word')
  expect(await port_ask({ ...drawer, token: 'guess' }, 'a card', 5)).toMatchObject({
    code: 'not_authorized',
  })
  expect(await port_ask(drawer, '   ', 5)).toMatchObject({ code: 'invalid_request' })
  expect(await port_ask(drawer, 'x'.repeat(5000), 5)).toMatchObject({ code: 'invalid_request' })
  const flood = await port_ask(drawer, 'x'.repeat(200_000), 5)
  expect(flood === null || flood.code === 'too_long').toBe(true)
  const got = await fetch(`http://127.0.0.1:${drawer.port}/draw`)
  expect(got.status).toBe(404)
})

test('a port that is not there answers nothing, and its file reads as no drawer', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-port-'))
  const binding = path.join(folder, 'a.binding')
  expect(port_read(binding)).toBeNull()
  fs.writeFileSync(port_file(binding), 'not json', { mode: 0o600 })
  expect(port_read(binding)).toBeNull()
  fs.writeFileSync(port_file(binding), JSON.stringify({ port: 1, token: 'word' }), {
    mode: 0o600,
  })
  fs.chmodSync(port_file(binding), 0o644)
  expect(port_read(binding)).toBeNull()
  fs.chmodSync(port_file(binding), 0o600)
  expect(port_read(binding)).toEqual({ port: 1, token: 'word' })
  expect(await port_ask({ port: 1, token: 'word' }, 'a card', 2)).toBeNull()
  fs.rmSync(folder, { recursive: true })
})

test('the drawer is told what it is, its binding, the styles, the parts and the commands', () => {
  const board = { folder: '/b/Music (aa)', parts: '/b/parts' }
  const system = drawer_system('Sprocket', '/tmp/a.binding', board, 'PRIMER')
  expect(system).toContain('part of Sprocket, an agent entity')
  expect(system).toContain('HANDUP:')
  expect(system).toContain('/tmp/a.binding')
  expect(system).toContain('/b/Music (aa)/style.md says')
  expect(system).toContain('--file - --json')
  expect(system).toContain('/b/parts')
  expect(system.endsWith('PRIMER')).toBe(true)
  expect(drawer_system('Sprocket', '/tmp/a.binding', null, 'PRIMER')).not.toContain('/style.md')
})

test('a drawer port file reached by a link or a second name is refused', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-port-'))
  const binding = path.join(folder, 'a.binding')
  const record = JSON.stringify({ port: 4321, token: 'word' })

  try {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-port-'))
    const target = path.join(outside, 'record.json')
    fs.writeFileSync(target, record, { mode: 0o600 })
    fs.symlinkSync(target, port_file(binding))
    const linked = port_read(binding)

    fs.rmSync(port_file(binding), { force: true })
    const named = path.join(folder, 'named.json')
    fs.writeFileSync(named, record, { mode: 0o600 })
    fs.linkSync(named, port_file(binding))

    expect([linked, port_read(binding)]).toEqual([null, null])
    fs.rmSync(outside, { recursive: true, force: true })
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a drawer port file other users can read is refused', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-port-'))
  const binding = path.join(folder, 'a.binding')
  const record = JSON.stringify({ port: 4321, token: 'word' })
  try {
    for (const mode of [0o640, 0o604, 0o644]) {
      fs.writeFileSync(port_file(binding), record, { mode: 0o600 })
      fs.chmodSync(port_file(binding), mode)
      expect(port_read(binding)).toBeNull()
    }
    fs.chmodSync(port_file(binding), 0o600)
    expect(port_read(binding)).toEqual({ port: 4321, token: 'word' })
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a drawing of 4000 four-byte characters reaches its drawer', async () => {
  const drawer = await port_open('word-emoji')
  const text = '😀'.repeat(4000)
  expect(await port_ask(drawer, text, 5)).toEqual({ code: 'drawn', answer: `Drew: ${text}` })
  const escaped = '\u0001'.repeat(4000)
  expect(await port_ask(drawer, escaped, 5)).toEqual({
    code: 'drawn',
    answer: `Drew: ${escaped}`,
  })
})

function port_dead_pid(): number {
  for (let pid = 999_000; pid < 4_000_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return pid
    }
  }
  throw Error('no dead process id was found to name an orphaned working copy')
}

test('a port read sweeps a dead working copy beside the binding and keeps a live one', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-port-sweep-'))
  const binding = path.join(folder, 'a.binding')
  const record = JSON.stringify({ port: 4321, token: 'word' })
  const held = port_file(binding)
  const dead = `${held}.${port_dead_pid()}.tmp`
  const live = `${held}.${process.pid}.tmp`
  try {
    fs.writeFileSync(held, record, { mode: 0o600 })
    fs.writeFileSync(dead, record, { mode: 0o600 })
    fs.writeFileSync(live, record, { mode: 0o600 })
    expect(port_read(binding)).toEqual({ port: 4321, token: 'word' })
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a streamed answer carrying a credential reports the credential refusal', async () => {
  const { answer_stream } = await import('./whiteboard_stream')
  const { private_credential_refusal } = await import('./whiteboard_scope')
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: 'a'.repeat(64) }
  const event = '01890f3c-8b1a-7def-8000-000000000001'
  const posted: Array<{ state: string; message?: string; draft?: string }> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        event: string; state: string; message?: string; draft?: string
      }
      if (body.message !== undefined || body.draft !== undefined) posted.push(body)
      return Response.json({ session: binding.session, event: body.event, state: body.state })
    },
  })
  try {
    const refused = () => {
      throw new Error('a refusal from the board was not expected')
    }
    const empty = await answer_stream(server.port!, binding, event, refused, (async function* () {
      yield ''
    })())
    expect(empty).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message: 'The answer piped in is up to 16 KiB of text.',
    })
    const record = JSON.stringify(binding)
    const outcome = await answer_stream(server.port!, binding, event, refused,
      (async function* () {
        yield `${record}\n`
      })())
    expect(outcome).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message: private_credential_refusal,
    })
    expect(posted).toEqual([])
  } finally {
    server.stop(true)
  }
})


test('drawing text with concealed characters is refused', async () => {
  const { port_text_valid } = await import('./drawer_port')
  expect(port_text_valid('Draw a box safely\u202e now')).toBe(false)
  expect(port_text_valid('Draw a box safely\u0000 now')).toBe(false)
  expect(port_text_valid('Draw a box safely\u0001 now')).toBe(false)
  expect(port_text_valid('Draw a box safely\ufffd now')).toBe(false)
  expect(port_text_valid('Draw a box safely \u{1f600}')).toBe(true)
})
