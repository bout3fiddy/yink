import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Options } from './commands'
import { whiteboard } from './whiteboard_commands'

const session = '0123456789abcdef'
const event_id = '01890f3c-8b1a-7def-8000-000000000001'
const audio = new TextEncoder().encode('recorded sound')
const digest = createHash('sha256').update(audio).digest('hex')
const old_data = process.env.BOARD_DATA_DIR
const temp_dirs: string[] = []

afterEach(() => {
  if (old_data === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = old_data
  while (temp_dirs.length > 0) fs.rmSync(temp_dirs.pop()!, { recursive: true, force: true })
})

test('a voice recording whose output file cannot be written says so plainly', async () => {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    res.writeHead(200, {
      'content-type': 'audio/webm',
      'content-length': String(audio.length),
      'x-voice-sha256': digest,
    })
    res.end(audio)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port

  try {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-save-')))
    temp_dirs.push(base)
    const data = path.join(base, 'data')
    const binding = path.join(base, 'board.binding')
    const blocked = path.join(base, 'blocked')
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) }), {
      mode: 0o600,
    })
    fs.writeFileSync(blocked, 'not a directory')
    process.env.BOARD_DATA_DIR = data

    const options = {
      out: path.join(blocked, 'voice.webm'),
      event: event_id,
      binding,
    } as unknown as Options
    const outcome = await whiteboard('whiteboard-voice', options)

    expect(outcome).toMatchObject({ kind: 'failure', code: 'voice_not_saved' })
    if (outcome.kind === 'failure') {
      expect(outcome.message).toMatch(/recording could not be saved/i)
      expect(outcome.next_action).toEqual({
        action: 'fix_usage',
        command: 'yink whiteboard-voice --out <file>',
      })
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('an interrupted voice or crop response body reports it unavailable', async () => {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    const crop = url.pathname.endsWith('/crop')
    res.writeHead(200, {
      'content-type': crop ? 'image/png' : 'audio/webm',
      'content-length': '1000',
      [crop ? 'x-crop-sha256' : 'x-voice-sha256']: 'a'.repeat(64),
    })
    res.write(Buffer.from([1, 2, 3, 4]), () => res.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port

  try {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cut-')))
    temp_dirs.push(base)
    const data = path.join(base, 'data')
    const binding = path.join(base, 'board.binding')
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) }), {
      mode: 0o600,
    })
    process.env.BOARD_DATA_DIR = data

    const voice_options = {
      out: path.join(base, 'voice.webm'),
      event: event_id,
      binding,
    } as unknown as Options
    const voice = await whiteboard('whiteboard-voice', voice_options)
    expect(voice).toMatchObject({ kind: 'failure', code: 'voice_unavailable' })
    if (voice.kind === 'failure') {
      expect(voice.next_action).toEqual({
        action: 'fix_usage',
        command: 'yink whiteboard-voice --help',
      })
    }

    const crop_options = {
      out: path.join(base, 'crop.png'),
      event: event_id,
      binding,
    } as unknown as Options
    const crop = await whiteboard('whiteboard-crop', crop_options)
    expect(crop).toMatchObject({ kind: 'failure', code: 'crop_unavailable' })
    if (crop.kind === 'failure') {
      expect(crop.next_action).toEqual({
        action: 'fix_usage',
        command: 'yink whiteboard-crop --help',
      })
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('a failed folder sync still reports the saved voice recording', async () => {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    res.writeHead(200, {
      'content-type': 'audio/webm',
      'content-length': String(audio.length),
      'x-voice-sha256': digest,
    })
    res.end(audio)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port

  try {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-folder-')))
    temp_dirs.push(base)
    const data = path.join(base, 'data')
    const binding = path.join(base, 'board.binding')
    const out = path.join(base, 'voice.webm')
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) }), {
      mode: 0o600,
    })
    process.env.BOARD_DATA_DIR = data
    const real = fs.fsyncSync
    fs.fsyncSync = ((descriptor: number) => {
      if (fs.fstatSync(descriptor).isDirectory()) {
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return real(descriptor)
    }) as typeof real
    try {
      const options = { out, event: event_id, binding } as unknown as Options
      const outcome = await whiteboard('whiteboard-voice', options)

      expect(outcome).toMatchObject({ kind: 'success', code: 'voice_saved' })
      expect(fs.readFileSync(out, 'utf8')).toBe(new TextDecoder().decode(audio))
    } finally {
      fs.fsyncSync = real
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('failed media writes leave a long new path ready for the next save', async () => {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    const crop = url.pathname.endsWith('/crop')
    res.writeHead(200, {
      'content-type': crop ? 'image/png' : 'audio/webm',
      'content-length': String(audio.length),
      [crop ? 'x-crop-sha256' : 'x-voice-sha256']: digest,
    })
    res.end(audio)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'media-retry-')))
    temp_dirs.push(base)
    const data = path.join(base, 'data')
    const binding = path.join(base, 'board.binding')
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({ session, owner: 'agent', token: 'a'.repeat(64) }), {
      mode: 0o600,
    })
    process.env.BOARD_DATA_DIR = data
    for (const [command, extension] of [
      ['whiteboard-crop', '.png'],
      ['whiteboard-voice', '.webm'],
    ] as const) {
      const out = path.join(base, `${'a'.repeat(249)}${extension}`)
      const options = { out, event: event_id, binding } as unknown as Options
      const real = fs.writeFileSync
      fs.writeFileSync = ((...args: Parameters<typeof real>) => {
        real(args[0], new Uint8Array(4), args[2])
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }) as typeof fs.writeFileSync
      let first: unknown
      try {
        first = await whiteboard(command, options)
      } finally {
        fs.writeFileSync = real
      }
      expect(first).toMatchObject({ kind: 'failure' })
      expect(fs.existsSync(out)).toBe(false)
      const link = fs.linkSync
      fs.linkSync = (() => {
        throw Object.assign(new Error('hard links are unavailable'), { code: 'EPERM' })
      }) as typeof fs.linkSync
      let second: unknown
      try {
        second = await whiteboard(command, options)
      } finally {
        fs.linkSync = link
      }
      expect(second).toMatchObject({ kind: 'success' })
      expect(fs.readFileSync(out).equals(Buffer.from(audio))).toBe(true)
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
