import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { giphy_config_path } from '../cli/giphy_key'
import { AssertionError } from '../shared/assert'
import { gif_made } from '../shared/gif_fixture'
import { gifs_found_max, picture_name } from '../shared/gifs'
import { time_real } from '../shared/time'
import { png } from '../simulation/agents/picture'
import { prng_named } from '../simulation/outside/chance'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { gif_sheets } from './gif_sheets'
import { server_start, static_files_load } from './http'
import { gifs_found } from './http_gifs'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-gifs-')))
const statics = path.join(directory, 'static')
const home = path.join(directory, 'home')
const before = { config: process.env.XDG_CONFIG_HOME, port: process.env.YINK_GIPHY_PORT }
const machine_key = '01'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}` }
const key_good = 'good0123456789abcdefghijklmnopqr'
const webp = new TextEncoder().encode('RIFF\x04\x00\x00\x00WEBPVP8 ')
const moving = new Uint8Array(gif_made(4, 2, [{ ms: 100, fill: 1 }, { ms: 100, fill: 2 }]))
const cat = {
  id: 'cat1',
  title: 'Happy Cat GIF by Somebody',
  images: { fixed_width: { width: '200', height: '150' } },
}

let asked: string[] = []
let answer: (url: URL) => Response
let giphy: ReturnType<typeof Bun.serve>
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string

beforeAll(() => {
  fs.mkdirSync(statics)
  fs.writeFileSync(
    path.join(statics, 'index.html'),
    '<!doctype html><html><title>Board</title></html>',
  )
  process.env.XDG_CONFIG_HOME = path.join(directory, 'config')
  giphy = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const url = new URL(request.url)
      asked.push(url.pathname + url.search)
      return answer(url)
    },
  })
  process.env.YINK_GIPHY_PORT = String(giphy.port)
})

afterAll(() => {
  giphy.stop(true)

  for (const [name, value] of [
    ['XDG_CONFIG_HOME', before.config],
    ['YINK_GIPHY_PORT', before.port],
  ] as const) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }

  fs.rmSync(directory, { recursive: true })
})

beforeEach(async () => {
  asked = []
  answer = (url) => {
    if (url.pathname.startsWith('/media/')) {
      return new Response(url.pathname.endsWith('.webp') ? webp : moving)
    }

    const good = url.searchParams.get('api_key') === key_good
    return good ? Response.json({ data: [cat] }) : new Response('{}', { status: 401 })
  }
  fs.rmSync(path.join(directory, 'config'), { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(home)
  settings_serve(home)
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error: AssertionError) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
  feature_switch(home, 'gifs', true)
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
  settings_serve(null)
})

const get = (rest: string) => fetch(`${origin}/api/gifs${rest}`, { headers: mac })
const key_post = (key: unknown) =>
  fetch(`${origin}/api/gifs/key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...mac },
    body: JSON.stringify({ key }),
  })
const code = async (response: Response) =>
  [response.status, ((await response.json()) as { code?: string }).code] as const

test('switched off, nothing is served and nobody is asked', async () => {
  feature_switch(home, 'gifs', false)

  for (const rest of ['?q=cat', '/file?id=cat1']) {
    expect((await get(rest)).ok).toBe(false)
  }

  expect((await key_post(key_good)).ok).toBe(false)
  expect(asked).toEqual([])
})

test('a key is tried before it is kept, for this person only, and never read back', async () => {
  expect(await code(await get('?q=cat'))).toEqual([409, 'no_key'])
  expect(await code(await key_post('no spaces allowed'))).toEqual([400, 'invalid_key'])
  expect(await code(await key_post(12))).toEqual([400, 'invalid_key'])
  expect(await code(await key_post('wrong0123456789abcdef'))).toEqual([403, 'key_refused'])
  expect(fs.existsSync(giphy_config_path())).toBe(false)

  expect(await code(await key_post(key_good))).toEqual([200, 'key_kept'])
  expect(fs.statSync(giphy_config_path()).mode & 0o077).toBe(0)
  const found = await get('?q=cat')
  expect(found.status).toBe(200)
  expect(await found.text()).not.toContain(key_good)
})

test('the page on the Mac itself keeps a key, and no other site or agent does', async () => {
  const from = (headers: Record<string, string>) => fetch(`${origin}/api/gifs/key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ key: key_good }),
  })
  const agent = await from({ origin, 'x-board-owner': 'm-1' })
  expect(agent.ok).toBe(false)
  expect((await from({ origin: 'https://elsewhere.example' })).ok).toBe(false)
  expect((await from({ origin, 'x-forwarded-for': '10.0.0.7' })).ok).toBe(false)
  expect(fs.existsSync(giphy_config_path())).toBe(false)
  expect(await code(await from({ origin }))).toEqual([200, 'key_kept'])
})

test('a search gives what a tile needs, and the same words again ask nobody', async () => {
  await key_post(key_good)
  asked = []
  const found = { found: [{ id: 'cat1', width: 200, height: 150, title: 'Happy Cat' }] }
  expect(await (await get('?q=Happy%20%20Cat')).json()).toEqual(found)
  expect(await (await get('?q=happy%20cat')).json()).toEqual(found)
  expect(asked).toHaveLength(1)
  expect(new URL(asked[0]!, origin).searchParams.get('q')).toBe('happy cat')
  expect(await code(await get(`?q=${'a'.repeat(51)}`))).toEqual([400, 'words_too_long'])
})

test('what Giphy cannot do is said, and nothing of its answer is passed on', async () => {
  await key_post(key_good)
  const cases: [Response, number, string][] = [
    [new Response('{}', { status: 429 }), 429, 'giphy_full'],
    [new Response('{}', { status: 401 }), 409, 'no_key'],
    [new Response('secret words', { status: 500 }), 502, 'giphy_away'],
    [new Response('not json'), 503, 'gifs_failed'],
    [Response.redirect('http://127.0.0.1:1/'), 502, 'giphy_away'],
    [new Response(new Uint8Array(3 * 1024 * 1024)), 502, 'giphy_away'],
  ]

  for (const [index, [given, status, said]] of cases.entries()) {
    answer = () => given
    expect(await code(await get(`?q=case${index}`))).toEqual([status, said])
  }
})

test('a file is asked for by its id alone, and handed on only as what it is', async () => {
  const whole = await get('/file?id=cat1')
  expect(whole.headers.get('content-type')).toBe('image/gif')
  expect(new Uint8Array(await whole.arrayBuffer())).toEqual(moving)
  const tile = await get('/file?id=cat1&look=tile')
  expect(tile.headers.get('content-type')).toBe('image/webp')
  expect(asked).toEqual(['/media/cat1/giphy-downsized.gif', '/media/cat1/200w.webp'])

  asked = []

  for (const id of ['', '..', 'a/b', 'a%2Fb', 'http://127.0.0.1', 'a'.repeat(41)]) {
    expect(await code(await get(`/file?id=${id}`))).toEqual([400, 'invalid_id'])
  }

  expect(await code(await get('/file?id=cat1&look=constructor'))).toEqual([400, 'invalid_look'])
  expect(asked).toEqual([])

  answer = (url) => url.pathname.endsWith('/giphy-downsized.gif')
    ? new Response(moving, { status: 404 }) : new Response(moving)
  expect((await get('/file?id=cat1')).status).toBe(200)
  expect(asked).toEqual(['/media/cat1/giphy-downsized.gif', '/media/cat1/giphy.gif'])
  asked = []
  answer = () => new Response(null, { status: 404 })
  expect(await code(await get('/file?id=cat1'))).toEqual([502, 'giphy_away'])
  expect(asked).toHaveLength(3)

  answer = () => new Response('<script>', { headers: { 'content-type': 'image/gif' } })
  expect(await code(await get('/file?id=cat1'))).toEqual([502, 'giphy_away'])
})

test('what is found is checked: ids, shapes, count and doubles', () => {
  const many = Array.from({ length: 50 }, (_, index) => ({ ...cat, id: `cat${index}` }))
  expect(gifs_found({ data: many })).toHaveLength(gifs_found_max)
  const odd = [null, 1, {}, { ...cat, id: '../x' }, { ...cat, images: {} }, cat, cat]
  expect(gifs_found({ data: odd })).toHaveLength(1)
  expect(gifs_found({ data: [{ ...cat, title: 7 }] })[0]!.title).toBe('GIF')

  for (const value of [null, {}, { data: 'x' }, []]) expect(gifs_found(value)).toEqual([])
})

const held = (body: unknown) => fetch(`${origin}/api/gifs/held`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...mac },
  body: JSON.stringify(body),
})

test('a GIF chosen is taken as its picture, and nothing else is', async () => {
  const session = 'a'.repeat(16)
  const picture = (edge: number, bytes: string) =>
    ({ session, width: edge, height: edge, png: bytes })
  const small = Buffer.from(png(prng_named(1, 'gif'), 2, 2)).toString('base64')
  const good = { sheet: picture(2, small) }
  expect(await code(await held(good))).toEqual([200, 'gif_taken'])
  expect(await gif_sheets.held(picture_name(small)))
    .toMatchObject({ width: 2, height: 2, png: small })
  const odd = [null, {}, { sheet: null }, { sheet: picture(3, small) }, { sheet: picture(2, 'x') }]
  for (const body of odd) expect(await code(await held(body))).toEqual([400, 'invalid_gif'])
  expect(await code(await get('/held'))).toEqual([405, 'method_not_allowed'])
})

test('one from Giphy is fetched once by its id, and drawn here', async () => {
  const giphy = { id: 'once1', searched: 'cat', title: 'Cat' }
  expect(await code(await held({ giphy }))).toEqual([200, 'gif_taken'])
  expect(await code(await held({ giphy: { ...giphy, searched: 'dog' } })))
    .toEqual([200, 'gif_taken'])
  expect(asked).toEqual(['/media/once1/giphy-downsized.gif'])

  const odd = [null, {}, { id: 'once1' }, { ...giphy, id: '../x' }, { ...giphy, more: '' },
    { ...giphy, title: 'x'.repeat(513) }]
  for (const one of odd) {
    expect(await code(await held({ giphy: one }))).toEqual([400, 'invalid_id'])
  }

  answer = () => new Response('', { status: 500 })
  const later = { ...giphy, id: 'later1' }
  const ask = async () => await code(await held({ giphy: later }))
  expect(await ask()).toEqual([502, 'giphy_away'])
  answer = () => new Response(moving)
  expect(await ask()).toEqual([200, 'gif_taken'])
})

test('a long Giphy title is cut with a sign within the space allowed', () => {
  const fits = 'a'.repeat(79) + '😀'
  expect(gifs_found({ data: [{ ...cat, title: fits }] })[0]!.title).toBe(fits)

  const shown = gifs_found({ data: [{ ...cat, title: `${fits} and more` }] })[0]!.title
  expect([...shown].length).toBe(80)
  expect(shown.endsWith('…')).toBe(true)
  expect([...shown].every((character) => character !== '\ufffd')).toBe(true)
})

test('a foreign page cannot spend the owner key through local GIF reads', async () => {
  await key_post(key_good)
  asked = []
  const foreign = { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' }
  const search = await fetch(`${origin}/api/gifs?q=elsewhere`, { headers: foreign })
  expect(search.status).toBe(200)
  expect(await search.json()).toEqual({ found: [] })
  const file = await fetch(`${origin}/api/gifs/file?id=cat1`, {
    headers: { 'sec-fetch-site': 'cross-site' },
  })
  expect(file.status).toBe(200)
  expect(asked).toEqual([])

  const own = await fetch(`${origin}/api/gifs?q=own`, {
    headers: { origin, 'sec-fetch-site': 'same-origin' },
  })
  expect(own.status).toBe(200)
  expect(asked).toHaveLength(1)
  asked = []
  const program = await fetch(`${origin}/api/gifs?q=program`)
  expect(program.status).toBe(200)
  expect(asked).toHaveLength(1)
})
