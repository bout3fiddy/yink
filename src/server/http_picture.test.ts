import { expect, test } from 'bun:test'
import { png_make, red } from '../../tests/picture_file'
import { picture_src } from '../shared/board_picture'
import { whiteboard_protocol } from '../shared/whiteboard'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { picture_get_route } from './http_picture'
import { whiteboard_route } from './http_whiteboard'

const key = '1'.repeat(64)
const owner = 'session-one'
const day_ms = 24 * 60 * 60 * 1000
const picture = (shade: number) =>
  png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])

function request(action: string, token: string, value?: object) {
  const body = value && JSON.stringify(value)
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: body ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': owner,
      ...(body && { 'content-type': 'application/json', 'content-length': `${body.length}` }),
    },
  })
}

async function linked() {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = request('link', key, { owner, protocol: whiteboard_protocol })
  const binding = await (await whiteboard_route(link, registry, 'default', key, true)).json()
  const session = String(binding.session)
  const run = async (action: string, value?: object) => {
    const asked = request(action, String(binding.token), value)
    const answer = await whiteboard_route(asked, registry, session, key, true)
    return { status: answer.status, body: (await answer.json()) as Record<string, any> }
  }
  const board = () => {
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error(lookup.kind)
    return lookup.board
  }
  const restart = () => {
    registry.close()
    registry = BoardRegistry.open(env)
  }
  const status = async (hash: string) => {
    const url = new URL('http://127.0.0.1' + picture_src(session, hash))
    return (await picture_get_route(board(), url)).status
  }
  return { run, board, restart, time, status, close: () => registry.close() }
}

test('a picture sent again after its day is kept past the next restart', async () => {
  const run = await linked()
  try {
    const png = picture(1).toString('base64')
    const first = await run.run('picture', { png })
    expect(first.status).toBe(200)
    const hash = String(first.body.hash)
    run.time.advance(day_ms + 60_000)
    const again = await run.run('picture', { png })
    expect(again.status).toBe(200)
    expect(again.body.hash).toBe(hash)
    run.restart()
    expect(await run.status(hash)).toBe(200)
  } finally {
    run.close()
  }
})
