import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repo_root } from '../cli/board_process'
import { which } from './runtime'

const node = which('node')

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

async function node_script_answer(script: string): Promise<Record<string, unknown>> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-node-'))
  try {
    const built = await Bun.build({
      entrypoints: [path.join(repo_root, 'src', 'runtime', 'serve_node.ts')],
      target: 'node',
      format: 'esm',
      outdir: work,
      naming: 'serve_node.mjs',
    })
    expect(built.success).toBe(true)
    const ran = Bun.spawnSync([node!, '--input-type=module', '-e', script], {
      env: {
        ...process.env,
        NODE_NO_WARNINGS: '1',
        SERVE_NODE: path.join(work, 'serve_node.mjs'),
      },
      timeout: 15_000,
    })
    expect(ran.stderr.toString()).toBe('')
    return JSON.parse(ran.stdout.toString()) as Record<string, unknown>
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

function slow_limits_script(): string {
  return [
    "import net from 'node:net'",
    "import { pathToFileURL } from 'node:url'",
    "const { serve_node } = await import(pathToFileURL(process.env.SERVE_NODE).href)",
    'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))',
    'const stalled = new ReadableStream({',
    "  start(controller) { controller.enqueue(new TextEncoder().encode('ready')) },",
    '})',
    'const server = await serve_node({',
    "  port: 0, hostname: '127.0.0.1', max_body_bytes: 1024,",
    '  async fetch(request) {',
    '    const path = new URL(request.url).pathname',
    "    if (path === '/stream') return new Response(stalled)",
    '    await sleep(500)',
    "    return new Response('late', { status: path === '/slow' ? 200 : 403 })",
    '  },',
    '  websocket: { max_message_bytes: 1024, open() {}, message() {}, close() {} },',
    '}, 200)',
    'const ask = (text, wait_ms) => new Promise((resolve) => {',
    "  const socket = net.connect(server.port, '127.0.0.1')",
    "  let said = '', timer, settled = false",
    '  const done = (closed) => {',
    '    if (settled) return',
    '    settled = true',
    '    clearTimeout(timer)',
    '    socket.destroy()',
    '    resolve({ said, closed })',
    '  }',
    '  timer = setTimeout(() => done(false), wait_ms)',
    "  socket.on('data', (chunk) => { said += chunk.toString('latin1') })",
    "  socket.on('error', () => done(false))",
    "  socket.on('close', () => done(true))",
    '  socket.write(text)',
    '})',
    "const streamed = await ask('GET /stream HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n" +
      "Connection: close\\r\\n\\r\\n', 1200)",
    "const slow = await ask('GET /slow HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n" +
      "Connection: close\\r\\n\\r\\n', 2000)",
    'const upgrade = [',
    "  'GET /late HTTP/1.1',",
    "  'Host: 127.0.0.1',",
    "  'Connection: Upgrade',",
    "  'Upgrade: websocket',",
    "  'Sec-WebSocket-Version: 13',",
    "  'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',",
    "  '',",
    "  '',",
    "].join('\\r\\n')",
    'const refused = await ask(upgrade, 2000)',
    'await server.stop(true)',
    'console.log(JSON.stringify({',
    '  ready: streamed.said.includes(\'ready\'),',
    '  closed: streamed.closed,',
    "  slow: /^HTTP\\/1\\.1 (\\d{3})/.exec(slow.said)?.[1] ?? null,",
    "  refused: /^HTTP\\/1\\.1 (\\d{3})/.exec(refused.said)?.[1] ?? null,",
    '}))',
    'process.exit(0)',
  ].join('\n')
}

function absolute_target_script(): string {
  return [
    "import net from 'node:net'",
    "import { pathToFileURL } from 'node:url'",
    "const { serve_node } = await import(pathToFileURL(process.env.SERVE_NODE).href)",
    'let seen = null',
    'const server = await serve_node({',
    "  port: 0, hostname: '127.0.0.1', max_body_bytes: 1024,",
    '  fetch(request) {',
    '    const url = new URL(request.url)',
    '    seen = `${url.protocol}|${url.host}${url.pathname}`',
    "    return new Response('ok')",
    '  },',
    '  websocket: { max_message_bytes: 1024, open() {}, message() {}, close() {} },',
    '})',
    'const said = await new Promise((resolve) => {',
    "  const socket = net.connect(server.port, '127.0.0.1')",
    "  let said = '', settled = false",
    '  const done = () => {',
    '    if (settled) return',
    '    settled = true',
    '    socket.destroy()',
    '    resolve(said)',
    '  }',
    "  socket.on('data', (chunk) => { said += chunk.toString('latin1') })",
    "  socket.on('error', done)",
    "  socket.on('close', done)",
    '  socket.setTimeout(3000, done)',
    "  socket.write([",
    "    'GET https://lie.example/api/one HTTP/1.1',",
    "    'Host: 127.0.0.1:1',",
    "    'Connection: close',",
    "    '',",
    "    '',",
    "  ].join('\\r\\n'))",
    '})',
    'await server.stop(true)',
    "const status = /^HTTP\\/1\\.1 (\\d{3})/.exec(said)?.[1] ?? null",
    'console.log(JSON.stringify({ status, seen }))',
    'process.exit(0)',
  ].join('\n')
}

test.skipIf(node === null)(
  'on Node, slow handlers answer and stalled output still meets the idle limit',
  async () => {
    const answer = await node_script_answer(slow_limits_script())
    expect(answer.ready).toBe(true)
    expect(answer.closed).toBe(true)
    expect(answer.slow).toBe('200')
    expect(answer.refused).toBe('403')
  },
  20_000,
)

test.skipIf(node === null)(
  'on Node, an absolute-form target keeps the transport scheme and host',
  async () => {
    const answer = await node_script_answer(absolute_target_script())
    expect(answer.status).toBe('200')
    expect(answer.seen).toBe('http:|127.0.0.1:1/api/one')
  },
  20_000,
)
