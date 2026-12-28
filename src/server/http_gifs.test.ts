// The GIF routes on a real server, with a stand-in for Giphy on this computer: nothing here asks
// the real one, and the key is kept in a temporary config home.

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { giphy_config_path } from '../cli/giphy_key'
import { AssertionError } from '../shared/assert'
import { gif_made } from '../shared/gif_fixture'
import { gifs_found_max } from '../shared/gifs'
import { time_real } from '../shared/time'
import { png } from '../simulation/agents/picture'
import { prng_named } from '../simulation/outside/chance'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { gifs_found } from './http_gifs'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'
import { png_encode } from './png_scale'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-gifs-'))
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

// Pixels that no encoder makes smaller.
function png_noisy(edge: number): string {
  const rgba = new Uint8Array(4 * edge * edge)
  for (let at = 0; at < rgba.length; at += 65_536) {
    crypto.getRandomValues(rgba.subarray(at, at + 65_536))
  }
  return Buffer.from(png_encode({ width: edge, height: edge, rgba })).toString('base64')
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

  // A small GIF has no smaller copy: the next size is asked for, and an answer ends the asking.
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

test('what Giphy says a GIF shows comes with it, on one plain line', () => {
  const alt_text = 'A cat\n "dances"\u202e   by the  sea. ' + 'x'.repeat(400)
  const [found] = gifs_found({ data: [{ ...cat, alt_text }] })
  expect(found!.alt).toStartWith("A cat 'dances' by the sea. xxx")
  expect([...found!.alt!]).toHaveLength(240)
  expect(gifs_found({ data: [{ ...cat, alt_text: ' ' }] })[0]).not.toHaveProperty('alt')
})

test('a GIF held is taken to be put in words, and nothing else is', async () => {
  const words = (body: unknown) => fetch(`${origin}/api/gifs/words`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...mac },
    body: JSON.stringify(body),
  })
  const frame_png = Buffer.from(png(prng_named(1, 'gif'), 2, 2)).toString('base64')
  const frame = { session: 'a'.repeat(16), width: 2, height: 2, png: frame_png }
  const good = { name: '0123456789abcdef', frames: [frame], from: { searched: 'cat' } }
  expect(await code(await words(good))).toEqual([200, 'gif_taken'])
  const odd = [
    null, {}, { ...good, name: '../x' }, { ...good, frames: [] }, { ...good, frames: [null] },
    { ...good, frames: Array(5).fill(frame) }, { ...good, frames: [{ ...frame, width: 3 }] },
  ]
  for (const body of odd) expect(await code(await words(body))).toEqual([400, 'invalid_gif'])
  // Four frames that no encoder makes smaller still fit; a larger one is refused.
  const noisy = (edge: number) => ({
    session: frame.session, width: edge, height: edge, png: png_noisy(edge),
  })
  expect(await code(await words({ ...good, frames: Array(4).fill(noisy(320)) })))
    .toEqual([200, 'gif_taken'])
  expect(await code(await words({ ...good, frames: [noisy(321)] }))).toEqual([400, 'invalid_gif'])
  expect(await code(await get('/words'))).toEqual([405, 'method_not_allowed'])
})
