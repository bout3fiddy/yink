// A POST to /api/autosend whose body is not a page's sound is the caller's own mistake, answered
// 400 with what to send: never the 503 that says the models are starting. With AUTO_SEND_PORT=0
// no models run at all here, so a body that is right still finds them away.
// Method: drive `auto_send_route` itself, with no worker to reach.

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
