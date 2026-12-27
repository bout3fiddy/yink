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
import { project_create } from './project_commands'
import type { Options } from './commands'

test('a project created before its answer is lost is reported unconfirmed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-lost-')))
  const static_dir = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(static_dir)
  fs.mkdirSync(data_dir)
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(static_dir, 'index.html'), page)
  const prior = process.env.BOARD_DATA_DIR
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1',
    static_files: static_files_load(static_dir),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  let proxy: http.Server | undefined
  try {
    let proxy_port = 0
    proxy = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined || name === 'host' || name === 'content-length') continue
        headers[name] = Array.isArray(value) ? value.join(', ') : value
      }
      const response = await fetch(`http://127.0.0.1:${server.port}${req.url}`, {
        method: req.method, headers,
        body: req.method === 'GET' ? undefined : Buffer.concat(chunks),
      })
      const text = await response.text()
      if (req.method === 'POST' &&
        new URL(req.url!, 'http://localhost').pathname === '/api/projects') {
        res.destroy()
        return
      }
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (parsed.app === 'tldraw-sync') parsed.port = proxy_port
      res.writeHead(response.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(parsed))
    })
    await new Promise<void>((resolve) => proxy!.listen(0, '127.0.0.1', resolve))
    proxy_port = (proxy.address() as { port: number }).port
    fs.writeFileSync(path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: proxy_port }))
    process.env.BOARD_DATA_DIR = data_dir
    const outcome = await project_create({ name: 'Work' } as Options)
    expect(registry.projects().map((project) => project.name)).toEqual(['Work'])
    expect(outcome.kind).toBe('failure')
    const said = outcome.kind === 'failure' ? outcome : null
    expect(said?.code).toMatch(/unconfirmed$/)
    expect(said?.message).not.toContain('not running')
    expect(said?.next_action).not.toMatchObject({ action: 'run', command: 'yink start' })
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    if (proxy) await new Promise<void>((resolve) => proxy!.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a project created before its answer is cut short is reported unconfirmed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-cut-')))
  const static_dir = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(static_dir)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(path.join(static_dir, 'index.html'), '<!doctype html><html></html>')
  const prior = process.env.BOARD_DATA_DIR
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1',
    static_files: static_files_load(static_dir),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  let proxy: http.Server | undefined
  try {
    let proxy_port = 0
    proxy = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined || name === 'host' || name === 'content-length') continue
        headers[name] = Array.isArray(value) ? value.join(', ') : value
      }
      const answer = await fetch(`http://127.0.0.1:${server.port}${req.url}`, {
        method: req.method, headers,
        body: req.method === 'GET' ? undefined : Buffer.concat(chunks),
      })
      const text = await answer.text()
      if (req.method === 'POST' &&
        new URL(req.url!, 'http://localhost').pathname === '/api/projects') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(text.slice(0, Math.max(1, Math.floor(text.length / 2))))
        return
      }
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (parsed.app === 'tldraw-sync') parsed.port = proxy_port
      res.writeHead(answer.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(parsed))
    })
    await new Promise<void>((resolve) => proxy!.listen(0, '127.0.0.1', resolve))
    proxy_port = (proxy.address() as { port: number }).port
    fs.writeFileSync(path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: proxy_port }))
    process.env.BOARD_DATA_DIR = data_dir
    let outcome: Awaited<ReturnType<typeof project_create>> | null = null
    try {
      outcome = await project_create({ name: 'Work' } as Options)
    } catch {
      outcome = null
    }
    expect(registry.projects().map((project) => project.name)).toEqual(['Work'])
    expect(outcome?.kind).toBe('failure')
    const said = outcome?.kind === 'failure' ? outcome : null
    expect(said?.code).toBe('save_unconfirmed')
    expect(said?.message).not.toContain('not running')
    expect(said?.next_action).toMatchObject({ action: 'ask_human' })
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    if (proxy) await new Promise<void>((resolve) => proxy!.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
