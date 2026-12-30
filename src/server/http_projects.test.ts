import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-projects-static-'))
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string

beforeAll(() => {
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(directory, 'index.html'), page)
})

afterAll(() => {
  fs.rmSync(directory, { recursive: true })
})

beforeEach(async () => {
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
})

const post = (pathname: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${origin}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const json = async (response: Response) => (await response.json()) as Record<string, any>
const listed = async () => json(await fetch(`${origin}/api/sessions`))
const unknown = 'ffffffffffffffff'

test('a project is made, filled, renamed and listed with the boards', async () => {
  expect((await listed()).projects).toEqual([])
  const made = await json(await post('/api/projects', { name: '  Tempo ' }))
  const tempo = made.project.id as string
  expect(Object.keys(made.project).sort()).toEqual(['boards', 'created_at_ms', 'id', 'name'])
  expect(made.project).toMatchObject({ name: 'Tempo', boards: [] })

  const inside = await json(await post('/api/sessions', { name: 'FastBridge', project: tempo }))
  const loose = await json(await post('/api/sessions', { name: 'testing board' }))
  const bridge = inside.session.id as string
  expect((await listed()).projects).toMatchObject([{ id: tempo, boards: [bridge] }])

  const move = { session: loose.session.id, project: tempo, from: null }
  expect((await json(await post('/api/sessions/move', move))).project.boards).toHaveLength(2)
  expect((await post('/api/sessions/move', move)).status).toBe(409)

  const order = { project: tempo, boards: [bridge, loose.session.id] }
  expect((await listed()).projects[0].boards).toEqual([loose.session.id, bridge])
  expect(await json(await post('/api/sessions/order', order))).toEqual(order)
  expect((await listed()).projects[0].boards).toEqual(order.boards)
  const status = async (body: object) => (await post('/api/sessions/order', body)).status
  expect(await status({ project: tempo, boards: [bridge] })).toBe(409)
  expect(await status({ project: null, boards: 'default' })).toBe(400)
  expect(await status({ project: null, boards: ['default'] })).toBe(200)
  expect((await listed()).arranged).toEqual(['default'])
  const renamed = await json(await post('/api/projects/rename', { project: tempo, name: 'Rhythm' }))
  expect(renamed.project).toMatchObject({ id: tempo, name: 'Rhythm', boards: order.boards })

  const second = (await json(await post('/api/projects', { name: 'Second' }))).project.id
  const placed = { session: bridge, project: tempo, from: tempo, index: 1 }
  expect((await json(await post('/api/sessions/move', placed))).project.boards).toEqual([
    loose.session.id,
    bridge,
  ])
  const first = { project: second, to: null, from: null, index: 0 }
  expect((await json(await post('/api/projects/move', first))).project.id).toBe(second)
  expect((await listed()).projects.map((one: { id: string }) => one.id)).toEqual([second, tempo])

  expect((await listed()).sessions).toContainEqual(inside.session)
})

test('deleting a project needs its own site and current name, and keeps its boards', async () => {
  const tempo = (await json(await post('/api/projects', { name: 'Tempo' }))).project.id as string
  await post('/api/sessions', { name: 'FastBridge', project: tempo })
  const boards = (await listed()).sessions
  const endpoint = '/api/projects/delete'
  const foreign = await post(endpoint, { project: tempo }, { origin: 'http://evil.example' })
  expect(foreign.status).toBe(403)
  expect((await post(endpoint, { project: tempo, name: 'Other' })).status).toBe(409)
  expect((await listed()).projects).toHaveLength(1)

  expect(await json(await post(endpoint, { project: tempo, name: 'Tempo' }))).toEqual({
    deleted: tempo,
  })
  expect(await listed()).toMatchObject({ projects: [], sessions: boards })
  expect((await post(endpoint, { project: tempo, name: 'Tempo' })).status).toBe(404)
})

test('a malformed or unknown project request is refused and changes nothing', async () => {
  const tempo = (await json(await post('/api/projects', { name: 'Tempo' }))).project.id as string
  const board = (await json(await post('/api/sessions', { name: 'A' }))).session.id as string
  const before = await listed()
  const refused: [string, unknown, number][] = [
    ['/api/projects', { name: 'two\nlines' }, 400],
    ['/api/projects', {}, 400],
    ['/api/projects', [], 400],
    ['/api/projects', ' '.repeat(2048), 413],
    ['/api/projects/rename', { project: tempo, name: '' }, 400],
    ['/api/projects/rename', { project: '../x', name: 'X' }, 400],
    ['/api/projects/rename', { project: unknown, name: 'X' }, 404],
    ['/api/sessions/order', { project: tempo, boards: [board] }, 409],
    ['/api/sessions/order', { project: tempo, boards: [7] }, 400],
    ['/api/sessions/order', { project: unknown, boards: [] }, 404],
    ['/api/sessions/order', { boards: ['default'] }, 400],
    ['/api/projects/delete', { project: tempo, name: 7 }, 400],
    ['/api/projects/delete', { project: tempo, name: null }, 400],
    ['/api/projects/delete', { project: tempo }, 400],
    ['/api/sessions/move', { session: board, project: unknown, from: null }, 404],
    ['/api/sessions/move', { session: unknown, project: tempo, from: null }, 404],
    ['/api/sessions/move', { session: board, project: tempo, from: tempo }, 409],
    ['/api/sessions/move', { session: board, project: tempo }, 400],
    ['/api/sessions/move', { session: 'default', project: tempo, from: null }, 409],
    ['/api/sessions/move', { session: board, project: tempo, from: null, index: -1 }, 400],
    ['/api/sessions/move', { session: board, project: tempo, from: null, index: 0.5 }, 400],
    ['/api/sessions/move', { session: board, project: tempo, from: null, index: '0' }, 400],
    ['/api/sessions/move', { session: board, project: tempo, from: null, index: 1 }, 409],
    ['/api/projects/move', { project: tempo, to: null, from: null, index: 1 }, 409],
    ['/api/projects/move', { project: tempo, to: null, from: null, index: -1 }, 400],
    ['/api/sessions', { name: 'B', project: unknown }, 404],
    ['/api/sessions', { name: 'B', project: 7 }, 400],
  ]

  for (const [pathname, body, status] of refused) {
    expect([pathname, (await post(pathname, body)).status]).toEqual([pathname, status])
  }

  expect((await fetch(`${origin}/api/projects`)).status).toBe(405)
  expect(await listed()).toEqual(before)
})

test('a full place of 64 boards can still be put in order', async () => {
  for (let n = 0; n < 63; n += 1) {
    const made = await post('/api/sessions', { name: `Board ${n}` })
    expect(made.status).toBe(200)
  }
  const sessions = (await listed()).sessions as { id: string }[]
  expect(sessions).toHaveLength(64)
  const boards = sessions.map((one) => one.id).reverse()
  const order = { project: null, boards }
  expect((await post('/api/sessions/order', order)).status).toBe(200)
  expect(await json(await post('/api/sessions/order', order))).toEqual(order)
})
test('a removal refuses a shown nesting that changed and the client sends its own', async () => {
  const made = async (name: string, parent?: string) =>
    (
      await json(
        await post('/api/projects', parent === undefined ? { name } : { name, parent }),
      )
    ).project
  const here = await made('Here')
  const there = await made('There')
  const project = await made('Tempo', here.id)
  const kept = await made('Kept', there.id)
  const board = (
    await json(await post('/api/sessions', { name: 'Plans', project: project.id }))
  ).session.id as string
  const shown = { ...project }
  const bad = { project: project.id, name: 'Tempo', from: 7 }
  expect((await post('/api/projects/delete', bad)).status).toBe(400)

  const original = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : input
    return original(url, init)
  }) as typeof fetch
  const { project_delete } = await import('../client/board_sessions')
  try {
    expect(await project_delete(kept)).toBe(true)
    const move = { project: project.id, to: there.id, from: here.id, index: 0 }
    expect((await post('/api/projects/move', move)).status).toBe(200)
    const unnamed = await post('/api/projects/delete', { project: project.id, name: 'Tempo' })
    expect(unnamed.status).toBe(409)
    expect(await json(unnamed)).toMatchObject({ code: 'project_changed' })
    const stale = { project: project.id, name: 'Tempo', from: here.id }
    expect((await post('/api/projects/delete', stale)).status).toBe(409)
    expect(await project_delete(shown)).toBe(false)
  } finally {
    globalThis.fetch = original
  }

  const file = { session: board, project: there.id, from: project.id, index: 0 }
  expect((await post('/api/sessions/move', file)).status).toBe(200)
  const board_gone = { session: board, name: 'Plans' }
  expect((await post('/api/sessions/delete', board_gone)).status).toBe(409)
  expect(
    await json(await post('/api/sessions/delete', { ...board_gone, project: there.id })),
  ).toEqual({ deleted: board })
  const project_gone = { project: project.id, name: 'Tempo', from: there.id }
  expect(await json(await post('/api/projects/delete', project_gone))).toEqual({
    deleted: project.id,
  })
})
