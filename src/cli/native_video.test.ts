import { expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Options } from './commands'
import { whiteboard } from './whiteboard_commands'

const session = '0123456789abcdef'
const prior_data_dir = process.env.BOARD_DATA_DIR

function opts(extra: Record<string, unknown>): Options {
  return {
    message: undefined, out: null, file: null, session: null, name: null, port: null,
    terminal: false, no_open: false, ...extra,
  } as unknown as Options
}

test('a full board states its refusal for a video and a PDF', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-video-')))
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const video = path.join(base, 'clip.mp4')
  const pdf = path.join(base, 'notes.pdf')
  const head = Buffer.alloc(24)
  head.write('ftyp', 4, 'ascii')
  head.write('isom', 8, 'ascii')
  fs.writeFileSync(video, head)
  fs.writeFileSync(pdf, '%PDF-1.7\n')
  let storage = false
  let port = 0
  const message = 'This board holds as much video as it can. ' +
    'Send the video waiting, or wait for an answer.'
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true, protocol: 4,
      }))
      return
    }
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (storage) {
        res.writeHead(503)
        const text = 'Check the board before trying again.'
        res.end(JSON.stringify({ code: 'storage_failure', message: text }))
        return
      }
      res.writeHead(507)
      res.end(JSON.stringify({ code: 'videos_full', message }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) }), {
      mode: 0o600,
    })
    process.env.BOARD_DATA_DIR = data
    for (const file of [video, pdf]) {
      const outcome = await whiteboard('whiteboard-picture', opts({ binding, file }))
      expect(outcome).toMatchObject({
        kind: 'failure', code: 'videos_full', message,
      })
    }
    storage = true
    const lost = await whiteboard('whiteboard-picture', opts({ binding, file: video }))
    expect(lost).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (prior_data_dir === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior_data_dir
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('an unanswered video keep reports that the save may exist', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-video-wait-')))
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const file = path.join(base, 'clip.mp4')
  const head = Buffer.alloc(24)
  head.write('ftyp', 4, 'ascii')
  head.write('isom', 8, 'ascii')
  fs.writeFileSync(file, head)
  let port = 0
  const sockets = new Set<import('node:net').Socket>()
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    req.resume()
    req.on('end', () => {
      if (url.pathname === '/api/status') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          app: 'tldraw-sync', pid: process.pid, port, session, native_only: true, protocol: 4,
        }))
      }
    })
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  const prior = process.env.BOARD_DATA_DIR
  const saved_timeout = AbortSignal.timeout
  const signal_api = AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) }), {
      mode: 0o600,
    })
    process.env.BOARD_DATA_DIR = data
    signal_api.timeout = (ms: number) => saved_timeout(Math.min(ms, 100))
    const asked = whiteboard('whiteboard-picture', opts({ binding, file })) as Promise<{
      code?: string
    }>
    const outcome = asked.then(
      (value) => String(value.code ?? 'none'),
      () => 'failed',
    )
    const said = await Promise.race([
      outcome,
      new Promise<string>((resolve) => setTimeout(() => resolve('unbounded'), 1500)),
    ])
    expect(said).toBe('save_unconfirmed')
  } finally {
    signal_api.timeout = saved_timeout
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(base, { recursive: true, force: true })
  }
})
