import { expect, test } from 'bun:test'
import { video_uploads_max } from '../shared/chat_video'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { video_admit } from './board_videos'
import { grant_end, grant_open } from './grant'
import { body_admit, body_reserve, preview_put } from './http_body'
import { render_route } from './http_render'
import { video_put_route } from './http_video'
import { wait_for_change } from './http_wait'

test('guest expiry releases a held subscription without a board change', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const until_ms = time.now_ms() + 10
  const guest = grant_open({ kind: 'guest', id: 'guest', time, until_ms: time.elapsed_ms() + 10 })
  const request = new Request('http://localhost/')
  body_admit(request, () => true, guest)
  const pending = wait_for_change(request, registry.news, 500)
  expect(registry.news.waiting).toBe(1)
  expect(time.run_next(until_ms)).toBe(true)
  expect(registry.news.waiting).toBe(0)
  expect(time.run_next(until_ms + 500)).toBe(false)
  expect(await pending).toBe('quiet')
  registry.destroy()
})

test('removing a member cancels a queued write and a stalled upload in the same turn', async () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  const linked = registry.link('agent')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const session = linked.session.id
  const room = registry.board(session)
  if (room.kind !== 'board') throw Error(room.kind)
  const { native, videos } = room.board
  const grant = registry.agent_grant(session, 'initial')
  const headers = { 'content-type': 'application/pdf', 'content-length': '64' }
  let cancelled = false
  const body = new ReadableStream({ cancel: () => { cancelled = true } })
  const request = new Request('http://localhost/', { headers, method: 'POST', body })
  body_admit(request, () => true, grant)
  const pending = video_put_route(request, registry, session, () => true, true)
  const disk = env.disk_board(session)
  await Promise.resolve()
  expect(disk.video_files()).toHaveLength(1)
  // Delay delivery to the board until the next turn. There is no queue inside it.
  const edit = Promise.resolve().then(() => native.revert(1, undefined, () => grant.live))
  expect(grant.live).toBe(true)
  const key = 'a'.repeat(64)
  const revision = registry.membership_revision(key, session)
  expect(registry.change_members(key, session, null, 'initial', revision)).toEqual({ member: null })
  expect(grant.live).toBe(false)
  expect(grant.owned).toBe(0)
  expect(cancelled).toBe(true)
  expect(disk.video_files()).toEqual([])
  const places = Array.from({ length: video_uploads_max }, () => video_admit(session, videos, 64))
  for (const release of places) {
    if (typeof release !== 'function') throw Error(release)
    release()
  }
  expect(await edit).toEqual({ kind: 'not_authorized' })
  expect((await pending).status).toBe(403)
  registry.destroy()
})

test('a revoked preview returns its byte budget before the next request', async () => {
  const time = new VirtualTime()
  const grant = grant_open({ kind: 'device', id: 'one', time })
  const budget = { available: 8 }
  const headers = { 'content-length': '8' }
  const body = new ReadableStream()
  const request = new Request('http://localhost/', { headers, method: 'PUT', body })
  body_admit(request, () => true, grant)
  const pending = preview_put(request, 8, () => true, () => { throw Error('late write') }, budget)
  expect(budget.available).toBe(0)
  grant_end(grant)
  expect(budget.available).toBe(8)
  expect((await pending).status).toBe(403)
  expect(budget.available).toBe(8)
})

test('two devices cannot share a session id until the first returns its place', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const linked = registry.link('agent')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const room = registry.board(linked.session.id)
  if (room.kind !== 'board') throw Error(room.kind)
  const first = grant_open({ kind: 'device', id: 'one', time })
  const second = grant_open({ kind: 'device', id: 'two', time })
  const socket = () => ({ readyState: 1, send() {}, close() {} })
  const left = socket()
  const right = socket()
  const { board } = room
  expect(board.session_open('id', 'draw', left, null, first)).toBe(true)
  expect(board.session_open('id', 'draw', right, null, second)).toBe(false)
  grant_end(first)
  expect(board.sessions_count('draw')).toBe(0)
  expect(board.session_open('id', 'draw', right, null, second)).toBe(true)
  board.session_close('id', left)
  expect(board.sessions_count('draw')).toBe(1)
  grant_end(second)
  expect(board.sessions_count('draw')).toBe(0)
  registry.destroy()
})

test('closing a socket can finish a read before revocation reaches its reservation', () => {
  const grant = grant_open({ kind: 'device', id: 'one', time: new VirtualTime() })
  const request = new Request('http://localhost/')
  body_admit(request, () => true, grant)
  let returned = 0
  grant.own(() => {
    finish()
    expect(returned).toBe(1)
  })
  const finish = body_reserve(request, () => { returned++ })
  grant_end(grant)
  finish()
  expect(returned).toBe(1)
})

test('a device forgotten while its picture is drawn is only refused', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const made = registry.create('Render revocation')
    if (made.kind !== 'created') throw Error('board not created')
    const session = made.session.id
    const found = registry.board(session)
    if (found.kind !== 'board') throw Error('board not opened')
    const stage = { readyState: WebSocket.OPEN, send() {}, close() {} }
    expect(found.board.session_open('stage', 'stage', stage)).toBe(true)

    const grant = grant_open({ kind: 'device', id: 'phone', time })
    const ask = JSON.stringify({ area: { x: 0, y: 0, w: 100, h: 100 } })
    const request = new Request('http://localhost/api/render', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(ask.length) },
      body: ask,
    })
    body_admit(request, grant)
    const pending = render_route(request, registry, session)
    let settled = false
    void pending.then(() => { settled = true })
    for (let turn = 0; turn < 8; turn++) await Promise.resolve()
    expect(settled).toBe(false)
    grant_end(grant)
    expect((await pending).status).toBe(403)
  } finally {
    registry.destroy()
  }
})
