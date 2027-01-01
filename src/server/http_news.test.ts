import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { path_latest } from '../shared/board_latest'
import { path_sessions } from '../shared/constants'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { bell_watchers_max, ChangeBell } from './change_bell'
import { server_start, static_files_load } from './http'
import { held_look, news_get, news_waits } from './http_news'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'news-http-'))
fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><title>Board</title></html>')
let server: Awaited<ReturnType<typeof server_start>> | null = null
let registry: BoardRegistry | null = null

async function setup() {
  settings_serve(path.join(root, 'home'))
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key: 'a'.repeat(64),
    static_files: static_files_load(root),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  return { origin: `http://127.0.0.1:${server.port}`, registry }
}

afterEach(() => {
  server?.stop(true)
  server = null
  registry?.destroy()
  registry = null
  settings_serve(null)
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const told = async (url: string, signal?: AbortSignal) => {
  const response = await fetch(url, signal ? { signal } : {})
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  return (await response.json()) as Record<string, unknown> & { version: string }
}
const until = async (ready: () => boolean) => {
  for (let turns = 0; !ready(); turns++) {
    if (turns > 2000) throw Error('It never came.')
    await Bun.sleep(1)
  }
}

for (const route of [path_sessions, path_latest]) {
  test(`${route} is held until a board changes, and answers with the whole list`, async () => {
    const { origin, registry } = await setup()
    const first = await told(origin + route)
    const began_ms = performance.now()
    const waiting = told(`${origin}${route}?since=${first.version}`)
    await until(() => registry.news.waiting === 1)
    const made = registry.create('Mechanics')
    if (made.kind !== 'created') throw Error(made.kind)

    const next = await waiting
    expect(performance.now() - began_ms).toBeLessThan(news_waits.recheck_ms / 2)
    expect(next.version).not.toBe(first.version)
    expect(JSON.stringify(next)).toContain(made.session.id)
    expect(await told(`${origin}${route}?since=${first.version}`)).toEqual(next)
    expect(JSON.stringify(await told(origin + route))).toContain(made.session.id)
    expect(registry.news.waiting).toBe(0)
  })

  test(`${route} refuses a version no list has, and forgets a reader that goes`, async () => {
    const { origin, registry } = await setup()
    for (const since of ['', '7', 'G'.repeat(16)]) {
      const refused = await fetch(`${origin}${route}?since=${since}`)
      expect(refused.status).toBe(400)
      expect(await refused.json()).toMatchObject({ code: 'invalid_since' })
    }
    const { version } = await told(origin + route)
    const gone = new AbortController()
    const left = told(`${origin}${route}?since=${version}`, gone.signal).catch(() => 'left')
    await until(() => registry.news.waiting === 1)
    gone.abort()
    expect(await left).toBe('left')
    await until(() => registry.news.waiting === 0)
  })
}

test('an agent joining or leaving a board rings for the lists that show it', async () => {
  const { origin, registry } = await setup()
  const made = registry.create('Plans', 'owner-Plans')
  if (made.kind !== 'created') throw Error(made.kind)
  const before = await told(origin + path_sessions)
  const joining = told(`${origin}${path_sessions}?since=${before.version}`)
  await until(() => registry.news.waiting === 1)
  const leave = registry.subscribe(made.session.id, () => {})
  const joined = await joining
  expect(joined.listening).toEqual([made.session.id])

  const leaving = told(`${origin}${path_sessions}?since=${joined.version}`)
  await until(() => registry.news.waiting === 1)
  leave?.()
  expect((await leaving).listening).toEqual([])
})

const asking = (since: string, signal = new AbortController().signal) =>
  new Request(`http://127.0.0.1${path_sessions}?since=${since}`, { signal })
const quick = { held_ms: 60, recheck_ms: 15, settle_ms: 1 }

test('a change that rings nothing is found by looking again', async () => {
  const bell = new ChangeBell()
  let name = 'Page 1'
  const read = () => Response.json({ name })
  const first = await (await news_get(asking('0'.repeat(16)), bell, read, quick)).json()
  const waits = { ...quick, held_ms: 10_000 }
  const waiting = news_get(asking(first.version), bell, read, waits)
  name = 'Page 2'
  expect(await (await waiting).json()).toMatchObject({ name: 'Page 2' })
  expect(bell.waiting).toBe(0)
})

test('a list that stays as it is is held to the bound, however often the bell rings', async () => {
  const bell = new ChangeBell()
  let reads = 0
  const read = () => {
    reads++
    return Response.json({ name: 'Page 1' })
  }
  const first = await (await news_get(asking('0'.repeat(16)), bell, read, quick)).json()
  reads = 0
  const ringing = setInterval(() => bell.ring(), 0)
  const waits = { held_ms: 120, recheck_ms: 60, settle_ms: 20 }
  const began_ms = performance.now()
  const held = await news_get(asking(first.version), bell, read, waits)
  clearInterval(ringing)
  expect(await held.json()).toEqual({ version: first.version, unchanged: true })
  expect(performance.now() - began_ms).toBeGreaterThanOrEqual(waits.held_ms - 2)
  expect(reads).toBeLessThanOrEqual(waits.held_ms / waits.settle_ms + 1)
})

test('with no room to wait a reader is told at once, and is not held', async () => {
  const bell = new ChangeBell()
  const stops = Array.from({ length: bell_watchers_max }, () => bell.watch(() => {}))
  expect(bell.watch(() => {})).toBeNull()
  const look = async () => null
  const began_ms = performance.now()
  const { signal } = new AbortController()
  expect(await held_look(signal, bell, look, { ...quick, held_ms: 60_000 })).toBeNull()
  expect(performance.now() - began_ms).toBeLessThan(1000)
  for (const stop of stops) stop?.()
  expect(bell.waiting).toBe(0)
})

test('a refusal is passed on as it is, held for or not', async () => {
  const read = () => Response.json({ code: 'storage_failure' }, { status: 503 })
  const answered = await news_get(asking('0'.repeat(16)), new ChangeBell(), read, quick)
  expect(answered.status).toBe(503)
  expect(await answered.json()).toEqual({ code: 'storage_failure' })
})

test('the bell tells each watcher once, and one told may wait again', () => {
  const bell = new ChangeBell()
  const heard: string[] = []
  bell.watch(() => {
    heard.push('a')
    bell.watch(() => heard.push('a again'))
  })
  const stop = bell.watch(() => heard.push('b'))
  stop?.()
  bell.ring()
  expect(heard).toEqual(['a'])
  bell.ring()
  bell.ring()
  expect(heard).toEqual(['a', 'a again'])
})

test('a full bell still rechecks after a refused wait', async () => {
  const bell = new ChangeBell()
  let name = 'Page 1'
  const read = () => Response.json({ name })
  const first = await (await news_get(asking('0'.repeat(16)), bell, read, quick)).json()
  const stops = Array.from({ length: bell_watchers_max }, () => bell.watch(() => {}))
  try {
    let scheduled = false
    const changing = () => {
      const response = Response.json({ name })
      if (!scheduled) {
        scheduled = true
        setTimeout(() => {
          name = 'Page 2'
        }, 0)
      }
      return response
    }
    const response = await news_get(asking(first.version), bell, changing, quick)
    expect(await response.json()).toMatchObject({ name: 'Page 2' })
  } finally {
    for (const stop of stops) stop?.()
  }
})

test('a forward wall-clock step does not end a held read early', async () => {
  const { grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  const request = new Request(`http://127.0.0.1${path_sessions}?since=0`)
  const grant = grant_open({ kind: 'device', id: 'device', time: time_real })
  body_admit(request, grant)
  let calls = 0
  try {
    const answer = await held_look(request, new ChangeBell(), async () => {
      calls += 1
      if (calls === 1) {
        wall_ms += 4000
        return null
      }
      return Response.json({ version: '1' })
    }, { held_ms: 2000, recheck_ms: 10, settle_ms: 1 })
    expect(calls).toBe(2)
    expect(answer).not.toBeNull()
  } finally {
    grant.end()
    Date.now = date_now
  }
})
