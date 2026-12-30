import { expect, test } from 'bun:test'
import { auto_send_path, auto_send_route } from './http_auto_send'
import { time_real } from '../shared/time'

function post(body: unknown): Request {
  const text = JSON.stringify(body)
  return new Request(`http://mac.local${auto_send_path}`, {
    method: 'POST',
    body: text,
    headers: {
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(text)}`,
    },
  })
}

function answer(body: unknown): Promise<{ status: number; code?: string }> {
  return auto_send_route(post(body), time_real).then(async (response) => ({
    status: response.status,
    code: ((await response.json()) as { code?: string }).code,
  }))
}

test('a body that is not a page sound is refused without saying the models are away', async () => {
  const port = process.env.AUTO_SEND_PORT
  process.env.AUTO_SEND_PORT = '0'
  try {
    const wrong: unknown[] = [
      { taken: false, sound: '' },
      { page: '', sound: '', taken: false },
      { page: 'voice-1', taken: false },
      { page: 5, sound: '', taken: false },
      { page: 'voice-1', sound: 5, taken: false },
      { page: 'voice-1', sound: '', taken: 'yes' },
      { page: 'voice-1', sound: '', taken: null },
      ['voice-1'],
      null,
      'voice-1',
      400,
    ]
    for (const body of wrong) {
      expect(await answer(body)).toEqual({ status: 400, code: 'invalid_sound' })
    }
    expect(await answer({ page: 'voice-1', taken: false, sound: '' })).toEqual({
      status: 503,
      code: 'auto_send_away',
    })
    expect(await answer({ page: 'voice-1', sound: 'AA==' })).toEqual({
      status: 503,
      code: 'auto_send_away',
    })
  } finally {
    if (port === undefined) delete process.env.AUTO_SEND_PORT
    else process.env.AUTO_SEND_PORT = port
  }
})

test('a sound that is not base64 is refused rather than blamed on the models', async () => {
  const port = process.env.AUTO_SEND_PORT
  process.env.AUTO_SEND_PORT = '0'
  try {
    const wrong: unknown[] = [
      { page: 'voice-1', taken: false, sound: 'not base64!' },
      { page: 'voice-1', taken: false, sound: 'AA' },
      { page: 'voice-1', taken: false, sound: 'A===' },
      { page: 'voice-1', taken: false, sound: '====' },
      { page: 'voice-1', taken: false, sound: 'AA-_AA==' },
      { page: 'voice-1', taken: false, sound: 'AA=A' },
    ]
    for (const body of wrong) {
      expect(await answer(body)).toEqual({ status: 400, code: 'invalid_sound' })
    }
    expect(await answer({ page: 'voice-1', taken: false, sound: 'AA==' })).toEqual({
      status: 503,
      code: 'auto_send_away',
    })
  } finally {
    if (port === undefined) delete process.env.AUTO_SEND_PORT
    else process.env.AUTO_SEND_PORT = port
  }
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('auto-send heats the repointed voice file before asking the models', async () => {
  const port = process.env.AUTO_SEND_PORT
  const config_home = process.env.XDG_CONFIG_HOME
  const ear_home = process.env.YINK_EAR_HOME
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'auto-send-voice-')))
  const config_dir = path.join(dir, 'config')
  const folder = path.join(config_dir, 'tldraw-sync')
  const config = path.join(folder, 'voice.toml')
  const ear = path.join(dir, 'ear')
  const here = path.join(folder, 'voice-here.toml')
  const when = new Date(1_600_000_000_000)
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(ear, { recursive: true })
  fs.writeFileSync(path.join(folder, 'voice-groq.toml'),
    'hear = "groq"\nkey = "sk-proj-abcdefghijklmnop_1234"\nurl = "http://127.0.0.1:7791/upload"\n',
    { mode: 0o600 })
  fs.writeFileSync(here, 'hear = "here"\n', { mode: 0o600 })
  fs.utimesSync(path.join(folder, 'voice-groq.toml'), when, when)
  fs.utimesSync(here, when, when)
  fs.symlinkSync('voice-groq.toml', config)
  fs.writeFileSync(path.join(ear, 'ear.sock'), '')
  process.env.XDG_CONFIG_HOME = config_dir
  process.env.YINK_EAR_HOME = ear
  process.env.AUTO_SEND_PORT = '0'
  try {
    fs.rmSync(config)
    fs.symlinkSync('voice-here.toml', config)
    const before = fs.statSync(here).mtimeMs
    const response = await auto_send_route(
      post({ page: 'voice-1', taken: false, sound: 'AAAA' }), time_real)
    expect(response.status).toBe(503)
    expect(fs.statSync(here).mtimeMs).toBeGreaterThan(before)
  } finally {
    if (port === undefined) delete process.env.AUTO_SEND_PORT
    else process.env.AUTO_SEND_PORT = port
    if (config_home === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_home
    if (ear_home === undefined) delete process.env.YINK_EAR_HOME
    else process.env.YINK_EAR_HOME = ear_home
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
