import { expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from '../server/board_registry'
import { server_start, static_files_load } from '../server/http'
import { pairing_create } from '../server/pairing'
import { session_create, session_rename } from './session_commands'
import type { Options } from './commands'

async function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-cli-')))
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><body></body></html>')
  const time = { ...time_real }
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  time.now_ms = () => 0.5
  const made = registry.create('Restored', undefined, null, 'person')
  time.now_ms = time_real.now_ms
  const session = made.kind === 'created' ? made.session.id : ''
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', static_files: static_files_load(root),
    pairing: pairing_create('test.local', 5173), on_fatal: (error) => { throw error },
  })
  let port = 0
  let renames = 0
  const proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = req.method === 'GET' ? undefined : Buffer.concat(chunks)
    const answer = await fetch(`http://127.0.0.1:${server.port}${req.url}`,
      { method: req.method, body, headers: { 'content-type': 'application/json' } })
    const text = await answer.text()
    const pathname = new URL(req.url!, 'http://localhost').pathname
    const cut = req.method === 'POST' && pathname === '/api/sessions'
    const partial = req.method === 'POST' && pathname === '/api/sessions/rename' && ++renames > 1
    if (cut || partial) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(partial ? JSON.stringify({ session: { id: session } })
        : text.slice(0, Math.max(1, text.length >> 1)))
      return
    }
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (parsed.app === 'tldraw-sync') parsed.port = port
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(parsed))
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  port = (proxy.address() as { port: number }).port
  fs.writeFileSync(path.join(root, 'server.json'), JSON.stringify({ pid: process.pid, port }))
  const prior = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = root
  const done = async () => {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { session, done }
}

const outcome_of = (run: () => Promise<unknown>): Promise<unknown> => run().catch(() => null)

test('a session write with an incomplete 200 answer says the save is unconfirmed', async () => {
  const { session, done } = await setup()
  try {
    const renamed = await outcome_of(() => session_rename({ session, name: 'Mine' } as Options))
    expect(renamed).toMatchObject({ kind: 'success', code: 'session_renamed' })
    const partial = await outcome_of(() => session_rename({ session, name: 'Work' } as Options))
    const cut = await outcome_of(() => session_create({ name: 'New' } as Options))
    for (const said of [partial, cut])
      expect(said).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
  } finally {
    await done()
  }
})
