import { afterAll, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { header_document_hash, image_size_bytes_max, path_stage_preview } from '../shared/constants'
import { generation_header } from '../shared/generation'
import { png_blank } from '../shared/png'
import { time_real } from '../shared/time'
import { board_default_id } from '../shared/board_session'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { test_pen_draw } from '../simulation/test_pen'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import zlib from 'node:zlib'
import { server_start, static_files_load } from './http'
import { pairing_create } from './pairing'

const png = png_blank().slice()
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-static-'))
let registry: BoardRegistry
let board: Board
let server: Awaited<ReturnType<typeof server_start>>
let origin: string

beforeAll(async () => {
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    '<!doctype html><html><title>Board</title></html>',
  )
  fs.mkdirSync(path.join(directory, 'assets'))
  fs.writeFileSync(path.join(directory, 'assets', 'app.js'), 'export {}')

  const script = Buffer.from(packed_script)
  fs.writeFileSync(path.join(directory, 'assets', 'packed.js'), script)
  fs.writeFileSync(path.join(directory, 'assets', 'packed.js.br'), zlib.brotliCompressSync(script))
  fs.writeFileSync(path.join(directory, 'assets', 'packed.js.gz'), zlib.gzipSync(script))
  fs.writeFileSync(path.join(os.tmpdir(), 'board-secret.txt'), 'secret')

  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  board = registry.board_open(board_default_id) as Board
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

afterAll(() => {
  server.stop(true)
  registry.destroy()
  fs.rmSync(directory, { recursive: true })
})

const packed_script = `export const words = '${'compressible '.repeat(400)}'`

test('a built script is sent compressed to a browser that reads it, plain to others', async () => {
  const plain_bytes = Buffer.byteLength(packed_script)
  const sizes: Record<string, number> = {}

  for (const [accept, encoding] of [
    ['gzip, deflate, br, zstd', 'br'],
    ['gzip, deflate', 'gzip'],
    ['GZIP;q=0.5', 'gzip'],
    ['identity', null],
    ['', null],
    ['brotli-like, xgzip', null],
  ] as const) {
    const reply = await fetch(`${origin}/assets/packed.js`, {
      headers: { 'accept-encoding': accept },
      decompress: false,
    } as RequestInit)
    expect(reply.status).toBe(200)
    expect(reply.headers.get('content-encoding')).toBe(encoding)
    expect(reply.headers.get('content-type')).toContain('javascript')
    expect(reply.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(reply.headers.get('vary')).toBe('accept-encoding')
    const body = Buffer.from(await reply.arrayBuffer())
    sizes[encoding ?? 'plain'] = body.length
    const text =
      encoding === 'br'
        ? zlib.brotliDecompressSync(body)
        : encoding === 'gzip'
          ? zlib.gunzipSync(body)
          : body
    expect(text.toString()).toBe(packed_script)
  }

  expect(sizes.plain).toBe(plain_bytes)
  expect(sizes.br! < sizes.gzip! && sizes.gzip! < plain_bytes / 10).toBe(true)

  for (const name of ['packed.js', 'packed.js.br', 'packed.js.gz']) {
    fs.rmSync(path.join(directory, 'assets', name))
  }

  fs.writeFileSync(path.join(directory, 'assets', 'app.js'), 'export const rebuilt = true')
  const kept = await fetch(`${origin}/assets/packed.js`, { headers: { 'accept-encoding': 'br' } })
  expect(kept.status).toBe(200)
  expect(await kept.text()).toBe(packed_script)

  const bare = await fetch(`${origin}/assets/app.js`, { headers: { 'accept-encoding': 'br' } })
  expect(bare.headers.get('content-encoding')).toBeNull()
  expect(await bare.text()).toBe('export {}')
})

const image_url = (hash: string) => `${origin}/api/drawing.png?document_hash=${hash}`
const put = (hash: string, body: Uint8Array) =>
  fetch(image_url(hash), { method: 'PUT', body: body as Uint8Array<ArrayBuffer> })

test('an empty board has no image, and says so', async () => {
  const response = await fetch(`${origin}/api/drawing.png`)
  expect(response.status).toBe(404)
  expect(await response.text()).toContain('The board is empty')
  expect(await (await fetch(`${origin}/api/drawing.json`)).json()).toEqual([])
})

test('a drawn shape reaches the board, and the image follows the document', async () => {
  await test_pen_draw(server.port as number, 'shape:test', () => board.shapes().length > 0)
  expect(board.shapes().map((shape) => shape.id)).toEqual(['shape:test'])
  const shapes = (await (await fetch(`${origin}/api/drawing.json`)).json()) as Array<{ id: string }>
  expect(shapes.map((shape) => shape.id)).toEqual(['shape:test'])

  const stale = await fetch(`${origin}/api/drawing.png`)
  expect(stale.status).toBe(503)
  expect(await stale.text()).toContain('presentation page is not open')

  expect((await put('0000000000000000', png)).status).toBe(204)
  expect((await fetch(`${origin}/api/drawing.png`)).status).toBe(503)

  expect((await put(board.document_state().hash, png)).status).toBe(204)
  const fresh = await fetch(`${origin}/api/drawing.png`)
  expect(fresh.status).toBe(200)
  expect(fresh.headers.get('content-type')).toBe('image/png')
  expect(fresh.headers.get('x-document-hash')).toBe(board.document_state().hash)
  expect([...new Uint8Array(await fresh.arrayBuffer())]).toEqual([...png])
})

test('a late export cannot evict the reusable current preview', async () => {
  const hash = board.document_state().hash
  const url = `${origin}${path_stage_preview}?session=${board_default_id}`
  const bytes = png_blank()
  expect((await put(hash, bytes)).ok).toBe(true)
  expect((await put('0000000000000000', png)).status).toBe(409)
  const preview = await fetch(url)
  expect(preview.status).toBe(200)
  expect(preview.headers.get(header_document_hash)).toBe(hash)
  expect([...new Uint8Array(await preview.arrayBuffer())]).toEqual([...bytes])
  expect(preview.headers.get('cache-control')).toBe('no-store')
  const old_page = await fetch(url, { headers: { [generation_header]: 'old' } })
  expect(old_page.status).toBe(412)
})

test('a truncated PNG cannot replace either kind of preview', async () => {
  if (!board.shapes().length) {
    await test_pen_draw(server.port as number, 'shape:preview', () => board.shapes().length > 0)
  }
  const hash = board.document_state().hash
  const page = [...board.page_shots.hashes().keys()][0]!
  const version = board.page_shots.hashes().get(page)!
  const path = '/api/page-shots?page=' + page + '&hash=' + version
  for (const address of [image_url(hash), origin + path]) {
    const upload = (body: Uint8Array) =>
      fetch(address, { method: 'PUT', body: body as Uint8Array<ArrayBuffer> })
    const good = png_blank()
    expect((await upload(good)).status).toBe(204)
    for (const broken of [good.slice(0, 24), good.slice(0, -1)]) {
      expect((await upload(broken)).status).toBe(415)
    }
    const result = await fetch(address)
    expect(result.headers.get('cache-control')).toContain('no-store')
    expect([...new Uint8Array(await result.arrayBuffer())]).toEqual([...good])
  }
})

test('malformed uploads are refused', async () => {
  expect((await put('not-a-hash', png)).status).toBe(400)
  expect((await put('0123456789ABCDEF', png)).status).toBe(400)
  expect((await put('0123456789abcdef', new TextEncoder().encode('not a png'))).status).toBe(415)
  expect((await put('0123456789abcdef', new Uint8Array(0))).status).toBe(415)
  const oversized = new Uint8Array(image_size_bytes_max + 1)
  oversized.set(png)
  expect((await put('0123456789abcdef', oversized)).status).toBe(413)
  expect((await fetch(image_url('0123456789abcdef'), { method: 'DELETE' })).status).toBe(405)
})

test('a sync connection must name a known role and a well-formed session', async () => {
  expect((await fetch(`${origin}/sync?role=admin&sessionId=a`)).status).toBe(400)
  expect((await fetch(`${origin}/sync?role=draw&sessionId=`)).status).toBe(400)
  expect((await fetch(`${origin}/sync?role=draw&sessionId=${'a'.repeat(65)}`)).status).toBe(400)
  expect((await fetch(`${origin}/sync?role=draw&sessionId=ok`)).status).toBe(400)
})

test('both pages are the built client, and only built files are served', async () => {
  for (const page of ['/', '/draw']) {
    const response = await fetch(`${origin}${page}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toContain('<title>Board</title>')
  }

  const asset = await fetch(`${origin}/assets/app.js`)
  expect(asset.headers.get('cache-control')).toContain('immutable')

  expect((await fetch(`${origin}/missing.js`)).status).toBe(404)
  expect((await fetch(`${origin}/../board-secret.txt`)).status).toBe(404)
  expect((await fetch(`${origin}/%2e%2e/board-secret.txt`)).status).toBe(404)
  expect((await fetch(`${origin}/assets/../../board-secret.txt`)).status).toBe(404)
  expect((await fetch(`${origin}/`, { method: 'POST' })).status).toBe(405)
})

test('the pairing and status endpoints describe the board', async () => {
  const pairing = (await (await fetch(`${origin}/api/pairing`)).json()) as { url: string }
  expect(pairing.url).toBe('http://test.local:5173/')
  const status = (await (await fetch(`${origin}/api/status`)).json()) as Record<string, unknown>
  expect(status.app).toBe('tldraw-sync')
  expect(status.pid).toBe(process.pid)
  expect(status.port).toBe(server.port)
  expect(status.draw_url).toBe('http://test.local:5173/')
  expect(status.stage_url).toBe(`http://localhost:${server.port}`)
  expect(status.shapes_count).toBe(1)
  expect(status.document_hash).toBe(board.document_state().hash)
  expect(status.pen_connected).toBe(false)
  expect(status.stage_connected).toBe(false)
})

test('switching multiplayer off ends guest leases and deleting a board frees places', async () => {
  const { feature_switch } = await import('../cli/features_kept')
  const { guest_header } = await import('../shared/multiplayer')
  const { guests_reset, guests_store } = await import('./http_guest_gate')
  const { settings_serve } = await import('./http_settings')
  const home = fs.mkdtempSync(path.join(directory, 'guest-feature-'))
  settings_serve(home)
  guests_reset()
  const guests = guests_store()
  const id = board_default_id
  const { code } = guests.invite_create(id)
  const knock = guests.knock(code, 'Sam', [], null)
  if (typeof knock === 'string') throw new Error(knock)
  const admitted = guests.admit(id, knock.id)
  if (typeof admitted === 'string') throw new Error(admitted)
  const polled = guests.knock_poll(knock.id, knock.secret)
  if (polled?.state !== 'admitted') throw new Error('guest not admitted')
  const headers = { [guest_header]: polled.token }
  const ws = new (WebSocket as any)(
    `ws://127.0.0.1:${server.port}/sync?role=draw&session=${id}&sessionId=guest-off`,
    { headers },
  ) as WebSocket
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = () => reject(new Error('guest socket refused'))
    })
    const closed = new Promise<number>((resolve) => {
      ws.onclose = (event) => resolve(event.code)
    })
    feature_switch(home, 'multiplayer', false)
    const shut = await Promise.race([closed, Bun.sleep(2000).then(() => 0)])
    expect(shut).toBe(4002)
    expect(guests.list(id)).toEqual([])
    feature_switch(home, 'multiplayer', true)
    expect((await fetch(`${origin}/api/multiplayer/me`, { headers })).status).toBe(401)

    const made = registry.create('Guest board')
    if (made.kind !== 'created') throw new Error('board not created')
    const other = made.session.id
    const invite = guests.invite_create(other)
    const removed = await fetch(`${origin}/api/sessions/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: other }),
    })
    expect(removed.status).toBe(200)
    expect(guests.list(other)).toEqual([])
    expect(guests.invites_active(other)).toEqual([])
    expect(guests.invite_board(invite.code)).toBeNull()
  } finally {
    ws.close()
    feature_switch(home, 'multiplayer', true)
    guests_reset()
    settings_serve(null)
  }
})

test('a start that finds its port taken leaves the keeper that was there before', async () => {
  const net = await import('node:net')
  const { server_run } = await import('./server_run')
  const { settings_serve } = await import('./http_settings')
  const { VoiceKeep, voice_keep_current, voice_keep_install } = await import('./voice_keep')
  const before = voice_keep_current()
  const prior_directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-prior-'))
  const prior = new VoiceKeep({
    directory: prior_directory,
    now_ms: () => 0,
    log: () => {},
  })
  voice_keep_install(prior)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-start-'))
  const data = path.join(root, 'data')
  const statics = path.join(root, 'static')
  fs.mkdirSync(data)
  fs.mkdirSync(statics)
  fs.writeFileSync(
    path.join(statics, 'index.html'),
    '<!doctype html><html><title>Yink</title></html>',
  )
  const blocker = net.createServer()
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject)
    blocker.listen(0, '0.0.0.0', () => resolve())
  })
  try {
    const started = await server_run({
      port: (blocker.address() as { port: number }).port,
      data_directory: data,
      static_directory: statics,
    })
    expect(started.kind).toBe('port_busy')
    expect(voice_keep_current()).toBe(prior)
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    voice_keep_install(before)
    settings_serve(null)
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(prior_directory, { recursive: true, force: true })
  }
})

test('an agent cannot approve a guest draft with its own binding credential', async () => {
  const { feature_switch } = await import('../cli/features_kept')
  const { guest_header } = await import('../shared/multiplayer')
  const { guests_reset, guests_store } = await import('./http_guest_gate')
  const { settings_serve } = await import('./http_settings')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-draft-'))
  const key = '07'.repeat(32)
  settings_serve(home)
  guests_reset()
  feature_switch(home, 'multiplayer', true)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    const made = own.create('Guest board')
    if (made.kind !== 'created') throw new Error('board not created')
    const id = made.session.id
    const added = own.change_members(key, id, 'Birch')
    if (typeof added === 'string' || added.member === null) throw new Error('member not added')
    const agent = added.member.id
    const guests = guests_store()
    const invite = guests.invite_create(id)
    const knock = guests.knock(invite.code, 'Sam', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    const admitted = guests.admit(id, knock.id)
    if (typeof admitted === 'string') throw new Error(admitted)
    const polled = guests.knock_poll(knock.id, knock.secret)
    if (polled?.state !== 'admitted') throw new Error('guest not admitted')
    const base = `http://127.0.0.1:${serving.port}`
    const post = (route: string, body: unknown, headers: Record<string, string>) =>
      fetch(`${base}${route}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const guest = { [guest_header]: polled.token }
    const drafted = await post(`/api/multiplayer/draft?session=${id}`, { text: 'Draw' }, guest)
    expect(drafted.status).toBe(200)
    const lookup = own.board(id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const draft = lookup.board.multiplayer.list_drafts()[0]!
    const decision = { draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept' }
    const credential = own.credential(key, id, agent)
    const refused = await post(`/api/multiplayer/draft/decide?session=${id}`, decision, {
      authorization: `Bearer ${credential}`, 'x-board-owner': agent,
    })
    expect(refused.status).toBe(403)
    expect(lookup.board.multiplayer.list_drafts()[0]?.state).toBe('pending')
    expect(lookup.board.events.chat().events).toHaveLength(0)
    const accepted = await post(`/api/multiplayer/draft/decide?session=${id}`, decision, {
      authorization: `Bearer ${key}`,
    })
    expect(accepted.status).toBe(200)
    expect(lookup.board.multiplayer.list_drafts()[0]?.state).toBe('accepted')
    expect(lookup.board.events.chat().events).toHaveLength(1)
  } finally {
    serving.stop(true)
    own.destroy()
    guests_reset()
    settings_serve(null)
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a guest credential cannot become the loopback owner when multiplayer is off', async () => {
  const { feature_switch } = await import('../cli/features_kept')
  const { guest_header } = await import('../shared/multiplayer')
  const { guest_cookie_legacy_header, guests_reset, guests_store } = await import(
    './http_guest_gate'
  )
  const { settings_serve } = await import('./http_settings')
  const home = fs.mkdtempSync(path.join(directory, 'guest-off-'))
  settings_serve(home)
  guests_reset()
  feature_switch(home, 'multiplayer', true)
  try {
    const guests = guests_store()
    const { code } = guests.invite_create(board_default_id)
    const knock = guests.knock(code, 'Sam', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    const admitted = guests.admit(board_default_id, knock.id)
    if (typeof admitted === 'string') throw new Error(admitted)
    const polled = guests.knock_poll(knock.id, knock.secret)
    if (polled?.state !== 'admitted') throw new Error('guest not admitted')
    const cookie = guest_cookie_legacy_header(polled.token, false).split(';')[0]!
    const credentials: Record<string, string>[] = [{ cookie }, { [guest_header]: polled.token }]
    expect((await fetch(`${origin}/api/multiplayer/me`, { headers: credentials[0] })).status).toBe(
      200,
    )

    feature_switch(home, 'multiplayer', false)
    for (let waited = 0; waited < 200 && guests.authenticate(polled.token) !== null; waited++) {
      await Bun.sleep(10)
    }
    expect(guests.authenticate(polled.token)).toBeNull()
    const flagged = await fetch(`${origin}/api/multiplayer/me`, { headers: credentials[0] })
    expect(flagged.status).toBe(404)

    for (const headers of credentials) {
      const read = await fetch(`${origin}/api/sessions`, { headers })
      expect(read.status).toBe(401)
      const write = await fetch(`${origin}/api/sessions`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'written by revoked guest' }),
      })
      expect(write.status).toBe(401)
    }
    expect((await fetch(`${origin}/api/sessions`)).status).toBe(200)
  } finally {
    feature_switch(home, 'multiplayer', true)
    guests_reset()
    settings_serve(null)
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('an agent on one board cannot approve a draft on another board', async () => {
  const { feature_switch } = await import('../cli/features_kept')
  const { guest_header } = await import('../shared/multiplayer')
  const { guests_reset, guests_store } = await import('./http_guest_gate')
  const { settings_serve } = await import('./http_settings')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-other-'))
  const key = '07'.repeat(32)
  settings_serve(home)
  guests_reset()
  feature_switch(home, 'multiplayer', true)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    const agent_made = own.create('Agent board')
    if (agent_made.kind !== 'created') throw new Error('agent board not created')
    const agent_board = agent_made.session.id
    const added = own.change_members(key, agent_board, 'Birch')
    if (typeof added === 'string' || added.member === null) throw new Error('member not added')
    const agent = added.member.id
    const target_made = own.create('Guest board')
    if (target_made.kind !== 'created') throw new Error('target board not created')
    const target = target_made.session.id
    const target_member = own.change_members(key, target, 'Maple')
    if (typeof target_member === 'string') throw new Error('target member not added')
    const guests = guests_store()
    const invite = guests.invite_create(target)
    const knock = guests.knock(invite.code, 'Sam', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    const admitted = guests.admit(target, knock.id)
    if (typeof admitted === 'string') throw new Error(admitted)
    const polled = guests.knock_poll(knock.id, knock.secret)
    if (polled?.state !== 'admitted') throw new Error('guest not admitted')
    const base = `http://127.0.0.1:${serving.port}`
    const post = (route: string, body: unknown, headers: Record<string, string>) =>
      fetch(`${base}${route}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const guest = { [guest_header]: polled.token }
    const drafted = await post(`/api/multiplayer/draft?session=${target}`, { text: 'Draw' }, guest)
    expect(drafted.status).toBe(200)
    const lookup = own.board(target)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const draft = lookup.board.multiplayer.list_drafts()[0]!
    const decision = { draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept' }
    const credential = own.credential(key, agent_board, agent)
    const refused = await post(`/api/multiplayer/draft/decide?session=${target}`, decision, {
      authorization: `Bearer ${credential}`, 'x-board-owner': agent,
    })
    expect(refused.status).toBe(403)
    expect(lookup.board.multiplayer.list_drafts()[0]?.state).toBe('pending')
    expect(lookup.board.events.chat().events).toHaveLength(0)
  } finally {
    serving.stop(true)
    own.destroy()
    guests_reset()
    settings_serve(null)
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a local agent bearer without x-board-owner cannot approve a guest draft', async () => {
  const { feature_switch } = await import('../cli/features_kept')
  const { guest_header } = await import('../shared/multiplayer')
  const { guests_reset, guests_store } = await import('./http_guest_gate')
  const { settings_serve } = await import('./http_settings')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bare-'))
  const key = '07'.repeat(32)
  settings_serve(home)
  guests_reset()
  feature_switch(home, 'multiplayer', true)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    const made = own.create('Guest board')
    if (made.kind !== 'created') throw new Error('board not created')
    const id = made.session.id
    const added = own.change_members(key, id, 'Birch')
    if (typeof added === 'string' || added.member === null) throw new Error('member not added')
    const agent = added.member.id
    const credential = own.credential(key, id, agent)
    const guests = guests_store()
    const invite = guests.invite_create(id)
    const knock = guests.knock(invite.code, 'Sam', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    const admitted = guests.admit(id, knock.id)
    if (typeof admitted === 'string') throw new Error(admitted)
    const polled = guests.knock_poll(knock.id, knock.secret)
    if (polled?.state !== 'admitted') throw new Error('guest not admitted')
    const base = `http://127.0.0.1:${serving.port}`
    const post = (route: string, body: unknown, headers: Record<string, string>) =>
      fetch(`${base}${route}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const guest = { [guest_header]: polled.token }
    const drafted = await post(`/api/multiplayer/draft?session=${id}`, { text: 'Draw' }, guest)
    expect(drafted.status).toBe(200)
    const lookup = own.board(id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const draft = lookup.board.multiplayer.list_drafts()[0]!
    const decision = { draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept' }
    const revision = own.membership_revision(key, id)
    const removed = own.change_members(key, id, null, agent, revision)
    if (typeof removed === 'string' || removed.member !== null) {
      throw new Error('member not removed')
    }
    const refused = await post(`/api/multiplayer/draft/decide?session=${id}`, decision, {
      authorization: `Bearer ${credential}`,
    })
    expect(refused.status).toBe(403)
    expect(lookup.board.multiplayer.list_drafts()[0]?.state).toBe('pending')
    expect(lookup.board.events.chat().events).toHaveLength(0)
  } finally {
    serving.stop(true)
    own.destroy()
    guests_reset()
    settings_serve(null)
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a drawing connection whose frame is dropped is ended so the page reopens', async () => {
  const { socket_minimal } = await import('./http')
  const socket_with = (sent_result: number) => {
    const sent: string[] = []
    const closes: number[] = []
    const socket = {
      data: {},
      readyState: WebSocket.OPEN,
      send: (message: string | Uint8Array) => {
        sent.push(typeof message === 'string' ? message : new TextDecoder().decode(message))
        return sent_result
      },
      close: (code?: number, _reason?: string) => {
        closes.push(code ?? 0)
      },
      getBufferedAmount: () => 0,
    }
    return { socket, sent, closes }
  }

  const healthy = socket_with(10)
  const page = socket_minimal(healthy.socket)
  page.send('{"type":"ping"}')
  expect(healthy.sent).toEqual(['{"type":"ping"}'])
  expect(healthy.closes).toEqual([])

  const waiting = socket_with(-1)
  const busy = socket_minimal(waiting.socket)
  busy.send('{"type":"ping"}')
  expect(waiting.sent).toEqual(['{"type":"ping"}'])
  expect(waiting.closes).toEqual([])

  const dropped = socket_with(0)
  const slow = socket_minimal(dropped.socket)
  slow.send('{"type":"ping"}')
  expect(dropped.sent).toEqual(['{"type":"ping"}'])
  expect(dropped.closes).toEqual([1013])
})

test('an agent bound to one board may not write a picture on another board', async () => {
  const key = '07'.repeat(32)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  try {
    const agent_made = own.create('Agent board')
    const drawn_made = own.create('Drawn board')
    if (agent_made.kind !== 'created' || drawn_made.kind !== 'created') {
      throw new Error('boards not created')
    }
    const agent_board = agent_made.session.id
    const target = drawn_made.session.id
    const added = own.change_members(key, agent_board, 'Birch')
    if (typeof added === 'string' || added.member === null) throw new Error('member not added')
    const agent = added.member.id
    const credential = own.credential(key, agent_board, agent)
    await test_pen_draw(serving.port as number, 'shape:one', () => {
      const drawn = own.board(target)
      return drawn.kind === 'board' && drawn.board.shapes().length > 0
    }, target)
    const lookup = own.board(target)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const hashes = lookup.board.page_shots.hashes()
    const page = [...hashes.keys()][0]!
    const headers = {
      'content-type': 'image/png',
      authorization: `Bearer ${credential}`,
      'x-board-owner': agent,
    }
    const at = `http://127.0.0.1:${serving.port}`
    const shot = `${at}/api/page-shots?session=${target}&page=${page}&hash=${hashes.get(page)!}`
    const sent = await fetch(shot, {
      method: 'PUT',
      headers,
      body: png_blank() as Uint8Array<ArrayBuffer>,
    })
    expect(sent.status).toBe(403)
    expect((await fetch(shot)).status).toBe(404)

    const image = `${at}/api/drawing.png?session=${target}` +
      `&document_hash=${lookup.board.document_state().hash}`
    const stored = await fetch(image, {
      method: 'PUT',
      headers,
      body: png_blank() as Uint8Array<ArrayBuffer>,
    })
    expect(stored.status).toBe(403)

    const local = await fetch(image, { method: 'PUT', body: png as Uint8Array<ArrayBuffer> })
    expect(local.status).toBe(204)
  } finally {
    serving.stop(true)
    own.destroy()
  }
})

test('unmatched guest codes open no board page to a machine from away', async () => {
  const { guests_store } = await import('./http_guest_gate')
  const invite = guests_store().invite_create(board_default_id)
  const away = { 'x-forwarded-for': '203.0.113.9' }
  const ask = (route: string) => fetch(`${origin}${route}`, { headers: away })

  for (const route of [
    '/',
    '/draw',
    '/draw?guest=',
    '/?guest=deadbeef',
    `/?guest=${invite.code}`,
    `/draw?guest=${invite.code}`,
    `/s/${board_default_id}?guest=`,
    `/s/${board_default_id}?guest=${'0'.repeat(32)}`,
  ]) {
    const answer = await ask(route)
    expect(answer.status).toBe(403)
    expect(await answer.text()).toContain('Pair this device')
  }

  const named = await ask(`/s/${board_default_id}?guest=${invite.code}`)
  expect(named.status).toBe(200)
  expect(await named.text()).toContain('<title>Board</title>')
})

test('a stranger through the handshake server finds no guest invite or knock route', async () => {
  const { device_cookie, headers_crossing } = await import('../shared/relay_frames')
  const { guests_store } = await import('./http_guest_gate')
  const handshake = 'https://handshake.test'
  const relay = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    relay_origin: handshake,
    on_fatal: (error) => {
      throw error
    },
  })
  const crossing = (...entries: [string, string][]) => {
    const headers = new Headers()
    for (const [name, value] of headers_crossing(entries)) headers.append(name, value)
    return headers
  }
  const dummy: [string, string] = ['cookie', `${device_cookie}=${'00'.repeat(32)}`]
  try {
    const at = `http://127.0.0.1:${relay.port}`
    const invite = guests_store().invite_create(board_default_id)
    const info = await fetch(`${at}/api/multiplayer/invite-info?code=${invite.code}`, {
      headers: crossing(dummy, ['origin', handshake]),
    })
    expect(info.status).toBe(403)
    await info.arrayBuffer()

    const body = JSON.stringify({ code: invite.code, name: 'Mallory' })
    const knock = await fetch(`${at}/api/multiplayer/knock`, {
      method: 'POST',
      headers: crossing(dummy, ['origin', handshake], ['content-type', 'application/json']),
      body,
    })
    expect(knock.status).toBe(403)
    await knock.arrayBuffer()

    const page = await fetch(
      `${at}/s/${board_default_id}?guest=${invite.code}`,
      { headers: crossing(dummy) },
    )
    expect(page.status).toBe(403)
    await page.arrayBuffer()
    expect(guests_store().invite_board(invite.code)).not.toBeNull()

    const here = await fetch(`${origin}/api/multiplayer/invite-info?code=${invite.code}`)
    expect(here.status).toBe(200)
    expect(await here.json()).toMatchObject({ board: board_default_id })
  } finally {
    await relay.stop(true)
  }
})

test('pairing, cookie restore and meetings are not fenced by generation', async () => {
  const { Devices } = await import('./devices')
  const { agents_serve } = await import('./http_agents')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { device_header } = await import('./http_gate')
  const devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
  const env = registry_environment_simulated(time_real)
  const generation = `n1-${'7'.repeat(32)}`
  env.disk.write_atomic('native.generation', Buffer.from(generation))
  const own = BoardRegistry.open(env)
  const linked = own.link('test-owner')
  if (linked.kind !== 'created') throw new Error(linked.kind)
  const entry = new Uint8Array(fs.readFileSync('index.html'))
  const key = '01'.repeat(32)
  const serving = await server_start({
    registry: own,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key: key,
    canvas_license: 'tldraw-2026-test/WyJrZXkiXQ.c2ln',
    static_files: new Map([['/index.html', { bytes: entry, type: 'text/html' }]]),
    on_fatal: (error) => {
      throw error
    },
  })
  const lan = '192.168.1.20:50041'
  const post = (route: string, body: string, extra: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${serving.port}${route}`, {
      method: 'POST',
      body,
      headers: {
        host: lan,
        origin: `http://${lan}`,
        'content-type': 'application/json',
        ...extra,
      },
    })
  try {
    const paired = await post('/api/devices/pair', JSON.stringify({ code: devices.code() }))
    expect(paired.status).toBe(200)
    const { token } = (await paired.json()) as { token: string }
    const cookie = await post('/api/devices/cookie', '{}', { [device_header]: token })
    expect(cookie.status).toBe(200)
    await cookie.arrayBuffer()
    const more = await post('/api/direct/more', '{}', { [device_header]: token })
    expect(more.status).toBe(404)
    await more.arrayBuffer()
    const fenced = await post('/api/sessions', '{}', { [device_header]: token })
    expect(fenced.status).toBe(412)
    await fenced.arrayBuffer()
    const local = (route: string) =>
      fetch(`http://127.0.0.1:${serving.port}${route}`, {
        method: 'POST',
        body: '{}',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      })
    const minted = await local('/api/devices/code')
    expect(minted.status).toBe(200)
    await minted.arrayBuffer()
    const forgotten = await local('/api/devices/forget')
    expect(forgotten.status).toBe(200)
    await forgotten.arrayBuffer()
  } finally {
    serving.stop(true)
    own.destroy()
  }
})

test('the built app is read only from ordinary single-named files in its own folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'static-fold-'))
  const inside = path.join(root, 'dist')
  const outside = path.join(root, 'outside.txt')
  fs.mkdirSync(path.join(inside, 'assets'), { recursive: true })

  try {
    fs.writeFileSync(path.join(inside, 'index.html'), '<html></html>')
    fs.writeFileSync(path.join(inside, 'assets', 'app.js'), 'export {}')
    fs.writeFileSync(outside, 'outside secret\n')

    const plain = static_files_load(inside)
    expect(plain.get('/index.html')?.bytes.length).toBe(13)
    expect(plain.get('/assets/app.js')?.bytes.length).toBe(9)

    fs.symlinkSync(outside, path.join(inside, 'leak.txt'))
    fs.linkSync(outside, path.join(inside, 'leak-hard.txt'))
    const linked = static_files_load(inside)
    expect(linked.has('/leak.txt')).toBe(false)
    expect(linked.has('/leak-hard.txt')).toBe(false)
    expect([...linked.keys()]).toContain('/assets/app.js')

    fs.symlinkSync('assets', path.join(inside, 'assets-link'))
    expect(static_files_load(inside).has('/leak.txt')).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a built app folder that is itself a link is not read', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'static-root-link-')))
  try {
    const outside = path.join(root, 'outside')
    const dist = path.join(root, 'dist')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'index.html'), '<html></html>')
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside secret\n')
    fs.symlinkSync(outside, dist, 'dir')
    let served: ReturnType<typeof static_files_load> | null = null
    try {
      served = static_files_load(dist)
    } catch {}
    expect(served?.has('/secret.txt') ?? false).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a device pairing refused by the disk is answered as a storage error', async () => {
  const { Devices } = await import('./devices')
  const { HomeFile } = await import('./home_file')
  const { agents_serve } = await import('./http_agents')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'device-pair-disk-'))
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
  const store = HomeFile.open(data)
  fs.mkdirSync(path.join(data, 'devices.registry.tmp'))
  const devices = Devices.open(store)
  agents_serve(devices)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own,
    port: 0,
    hostname: '127.0.0.1',
    machine_key: '01'.repeat(32),
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    home_file: store,
    on_fatal: (error) => {
      throw error
    },
  })
  try {
    const at = `http://127.0.0.1:${serving.port}`
    const payload = JSON.stringify({ code: devices.code() })
    const request = new Request(`${at}/api/devices/pair`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: at,
        'content-length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    })
    const fetcher = serving as unknown as { fetch: (request: Request) => Promise<Response> }
    const reply = await fetcher.fetch(request).catch(() => null)
    expect(reply?.status).toBe(503)
    expect(reply?.headers.get('content-type')).toContain('application/json')
    const body = (await reply!.json()) as { code?: string; message?: string }
    expect(body.code).toBe('storage_failure')
    expect(body.message).toContain('Check storage and retry.')

    fs.rmdirSync(path.join(data, 'devices.registry.tmp'))
    fs.rmSync(path.join(data, 'devices.registry'), { force: true })
    fs.mkdirSync(path.join(data, 'devices.registry'))
    const second_payload = JSON.stringify({ code: devices.code() })
    const second_request = new Request(`${at}/api/devices/pair`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: at,
        'content-length': String(Buffer.byteLength(second_payload)),
      },
      body: second_payload,
    })
    const second = await fetcher.fetch(second_request).catch(() => null)
    expect(second?.status).toBe(503)
    expect(await second!.json()).toMatchObject({
      code: 'storage_failure',
      message: 'Cannot write devices.registry. Check storage and retry.',
    })
  } finally {
    serving.stop(true)
    own.destroy()
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

async function claim_setup_server() {
  const key = '07'.repeat(32)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  const agent_made = own.create('Agent board'), other_made = own.create('Other board')
  if (agent_made.kind !== 'created' || other_made.kind !== 'created') {
    throw new Error('boards not created')
  }
  const agent_board = agent_made.session.id, other = other_made.session.id
  const added = own.change_members(key, agent_board, 'Birch')
  if (typeof added === 'string' || added.member === null) throw new Error('member not added')
  const agent = added.member.id
  const credential = own.credential(key, agent_board, agent)
  await test_pen_draw(serving.port as number, 'shape:other', () => {
    const found = own.board(other)
    return found.kind === 'board' && found.board.shapes().length > 0
  }, other)
  const claim = { authorization: `Bearer ${credential}`, 'x-board-owner': agent }
  return { own, serving, agent_board, other, agent, claim }
}

test('a claimed request naming another board is refused on every board route', async () => {
  const setup = await claim_setup_server()
  const at = `http://127.0.0.1:${setup.serving.port}`
  const { agent_board, other, claim } = setup
  try {
    const lookup = setup.own.board(other)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const hash = lookup.board.document_state().hash
    for (const route of [
      `/api/drawing.json?session=${other}`, `/api/status?session=${other}`,
      `${path_stage_preview}?session=${other}`,
      `/api/drawing.png?session=${other}&document_hash=${hash}`,
      `/sync?session=${other}&role=draw`,
    ]) {
      const asked = await fetch(`${at}${route}`, { headers: claim })
      expect(asked.status).toBe(403)
      await asked.arrayBuffer()
    }
    const post = { method: 'POST', headers: { ...claim, 'content-type': 'application/json' } }
    const picture = await fetch(`${at}/api/picture?session=${other}`, { ...post, body: '{}' })
    expect(picture.status).toBe(403)
    const sketch = JSON.stringify({ id: 'shape:x', revision: '00', edit: {} })
    const refused = await fetch(`${at}/api/sketches?session=${other}`, { ...post, body: sketch })
    expect(refused.status).toBe(403)
    const bare = await fetch(`${at}/api/board/prompt?session=${other}`, {
      headers: { authorization: claim.authorization },
    })
    expect(bare.status).toBe(403)
    const prompt = await fetch(`${at}/api/board/prompt?session=${other}`, { headers: claim })
    expect(prompt.status).toBe(403)
    for (const route of [
      `/api/sessions?session=${agent_board}`, `/api/pairing?session=${agent_board}`,
    ]) {
      expect((await fetch(`${at}${route}`, { headers: claim })).status).toBe(403)
    }
    const mine = await fetch(`${at}/api/drawing.json?session=${agent_board}`, { headers: claim })
    expect(mine.status).toBe(200)
    const plain = await fetch(`${at}/api/drawing.json?session=${other}`)
    expect(plain.status).toBe(200)
    const shapes = (await plain.json()) as Array<{ id: string }>
    expect(shapes.map((one) => one.id)).toContain('shape:other')
    const host = await fetch(`${at}/api/sessions`, { headers: { 'x-board-owner': setup.agent } })
    expect(host.status).toBe(403)
    const host_plain = await fetch(`${at}/api/sessions`)
    expect(host_plain.status).toBe(200)
    const body = (await host_plain.json()) as { sessions: { id: string }[] }
    expect(body.sessions.map((one) => one.id)).toContain(agent_board)
  } finally {
    setup.serving.stop(true)
    setup.own.destroy()
  }
})

test('an agent claim with an upgrade header cannot mint a pairing code', async () => {
  const { Devices } = await import('./devices')
  const { agents_serve } = await import('./http_agents')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
  const setup = await claim_setup_server()
  const at = `http://127.0.0.1:${setup.serving.port}`
  try {
    const refused = await fetch(`${at}/api/pairing?session=${setup.agent_board}`, {
      headers: {
        ...setup.claim,
        'x-board-stage': 'browser-qr',
        upgrade: 'websocket',
      },
    })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'unauthorized_agent' })
    expect(devices.list(null)).toEqual([])
    const valid = await fetch(`${at}/api/pairing?session=${setup.agent_board}`, {
      headers: { 'x-board-stage': 'browser-qr' },
    })
    expect(valid.status).toBe(200)
    const pairing = (await valid.json()) as { url: string }
    expect(new URL(pairing.url).searchParams.get('device')).toMatch(/^[0-9a-f]{32}$/)
  } finally {
    setup.serving.stop(true)
    setup.own.destroy()
  }
})

test('a board-bound agent cannot query data feeds that the owner reads', async () => {
  const { Database } = await import('bun:sqlite')
  const { feed_api_prefix } = await import('../shared/data_feed')
  const { SqliteFeedStore } = await import('./sqlite_feed')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-feed-'))
  const feeds = path.join(root, 'feeds')
  fs.mkdirSync(feeds)
  const database = new Database(path.join(feeds, 'live.sqlite'))
  const secret = 'owner-only-secret-row'
  database.exec(`CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('${secret}');`)
  database.close()
  const store = new SqliteFeedStore(feeds)
  const key = '07'.repeat(32)
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, feeds: store, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    const made = own.create('Agent board')
    if (made.kind !== 'created') throw new Error('board not made')
    const id = made.session.id
    const added = own.change_members(key, id, 'Birch')
    if (typeof added === 'string' || added.member === null) throw new Error('member not added')
    const agent = added.member.id
    const credential = own.credential(key, id, agent)
    const at = `http://127.0.0.1:${serving.port}`
    const query = JSON.stringify({ queries: [{ id: 'q', sql: 'SELECT x FROM t' }] })
    const claims: Record<string, string>[] = [
      { authorization: `Bearer ${credential}`, 'x-board-owner': agent },
      { authorization: `Bearer ${credential}` },
    ]
    for (const headers of claims) {
      const post = await fetch(`${at}${feed_api_prefix}live/query?session=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: query,
      })
      expect(post.status).toBe(403)
      expect(await post.text()).not.toContain(secret)
      const stream = await fetch(`${at}${feed_api_prefix}live/stream?session=${id}`, { headers })
      expect(stream.status).toBe(403)
      await stream.body?.cancel()
    }
    const owner = await fetch(`${at}${feed_api_prefix}live/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: query,
    })
    expect(owner.status).toBe(200)
    expect(await owner.text()).toContain(secret)
  } finally {
    serving.stop(true)
    own.destroy()
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a board-bound agent cannot read the owner global settings', async () => {
  const { settings_serve } = await import('./http_settings')
  const setup = await claim_setup_server()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-settings-'))
  const config = path.join(root, 'config')
  const folder = path.join(config, 'tldraw-sync')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const secret = 'Private words for every agent.'
  fs.writeFileSync(path.join(folder, 'prompt.md'), secret, { mode: 0o600 })
  const prior = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = config
  settings_serve(path.join(root, 'home'))
  const at = `http://127.0.0.1:${setup.serving.port}`
  try {
    const owner = await fetch(`${at}/api/settings`)
    expect(owner.status).toBe(200)
    expect(await owner.text()).toContain(secret)
    for (const route of ['/api/settings', `/api/settings?session=${setup.agent_board}`]) {
      const claimed = await fetch(`${at}${route}`, { headers: setup.claim })
      const text = await claimed.text()
      expect(claimed.status).toBe(403)
      expect(text).not.toContain(secret)
    }
    const prompt = await fetch(`${at}/api/board/prompt?session=${setup.agent_board}`, {
      headers: setup.claim,
    })
    expect(prompt.status).toBe(200)
    await prompt.arrayBuffer()
  } finally {
    settings_serve(null)
    if (prior === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = prior
    fs.rmSync(root, { recursive: true, force: true })
    setup.serving.stop(true)
    setup.own.destroy()
  }
})

test('page files are read through a link only where nobody else can change the way', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'static-link-')))
  try {
    const inside = path.join(root, 'real', 'static')
    fs.mkdirSync(inside, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(inside, 'index.html'), '<!doctype html>', { mode: 0o600 })
    fs.symlinkSync('real', path.join(root, 'way'))
    const through = path.join(root, 'way', 'static')
    expect(static_files_load(through).has('/index.html')).toBe(true)
    fs.symlinkSync(inside, path.join(root, 'itself'))
    expect(() => static_files_load(path.join(root, 'itself'))).toThrow()
    const open = path.join(root, 'open')
    fs.mkdirSync(open)
    fs.symlinkSync(path.join(root, 'real'), path.join(open, 'way'))
    fs.symlinkSync(path.join('open', 'way'), path.join(root, 'twice'))
    expect(static_files_load(path.join(root, 'twice', 'static')).size).toBeGreaterThan(0)
    fs.chmodSync(open, 0o777)
    expect(() => static_files_load(path.join(open, 'way', 'static'))).toThrow()
    expect(() => static_files_load(path.join(root, 'twice', 'static'))).toThrow()
    fs.symlinkSync('round', path.join(root, 'round'))
    expect(() => static_files_load(path.join(root, 'round', 'static'))).toThrow()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('page files are refused from a writable folder or file', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'static-writable-')))
  try {
    const statics = path.join(root, 'static')
    fs.mkdirSync(statics, { mode: 0o700 })
    const index = path.join(statics, 'index.html')
    const good = path.join(statics, 'good.html')
    fs.writeFileSync(index, '<!doctype html>', { mode: 0o600 })
    fs.writeFileSync(good, '<!doctype html>', { mode: 0o600 })
    expect(static_files_load(statics).get('/index.html')).not.toBeNull()
    fs.chmodSync(statics, 0o777)
    expect(() => static_files_load(statics)).toThrow()
    fs.chmodSync(statics, 0o700)
    fs.chmodSync(index, 0o666)
    const loaded = static_files_load(statics)
    expect(loaded.has('/index.html')).toBe(false)
    expect(loaded.has('/good.html')).toBe(true)
  } finally {
    fs.chmodSync(root, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a board-bound agent cannot write the owner telemetry', async () => {
  const { TelemetryStore, telemetry_day, telemetry_file } = await import('./telemetry_store')
  const key = '07'.repeat(32)
  const now = 1_700_000_000_000
  const telemetry = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-telemetry-'))
  const store = new TelemetryStore({ directory: telemetry, now_ms: () => now, log: () => {} })
  const own = BoardRegistry.open(registry_environment_simulated(time_real))
  const serving = await server_start({
    registry: own, telemetry: store, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    const made = own.create('Agent board')
    if (made.kind !== 'created') throw new Error('board not created')
    const id = made.session.id
    const added = own.change_members(key, id, 'Birch')
    if (typeof added === 'string' || added.member === null) throw new Error('member not added')
    const agent = added.member.id
    const credential = own.credential(key, id, agent)
    const base = `http://127.0.0.1:${serving.port}`
    const day = path.join(telemetry, telemetry_file(telemetry_day(now)))
    const body = JSON.stringify({
      records: [{ ev: 'tap', dev: 'mac', page: 'aaaaaaaa', scr: 'forged', board: id }],
      dropped: 0,
    })
    const claims: Record<string, string>[] = [
      { authorization: `Bearer ${credential}`, 'x-board-owner': agent },
      { authorization: `Bearer ${credential}` },
    ]
    for (const headers of claims) {
      const refused = await fetch(`${base}/api/telemetry?session=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      })
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ code: 'unauthorized_agent' })
    }
    await store.settled()
    expect(fs.existsSync(day) ? fs.readFileSync(day, 'utf8') : '').not.toContain('"scr":"forged"')
    const owner = await fetch(`${base}/api/telemetry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        records: [{ ev: 'tap', dev: 'mac', page: 'aaaaaaaa', scr: 'home' }],
        dropped: 0,
      }),
    })
    expect(owner.status).toBe(204)
    await store.settled()
    expect(fs.readFileSync(day, 'utf8')).toContain('"scr":"home"')
  } finally {
    await store.settled()
    serving.stop(true)
    own.destroy()
    fs.rmSync(telemetry, { recursive: true, force: true })
  }
})

test('content codings with q=0 are refused and higher quality wins', async () => {
  const cases = [
    ['gzip, br;q=0', 'gzip'],
    ['br, gzip;q=0', 'br'],
    ['gzip;q=1, br;q=0.1', 'gzip'],
    ['gzip;q=0.1, br;q=1', 'br'],
    ['br;q=0', null],
    [`${'x'.repeat(252)}, br;q=0, gzip`, 'gzip'],
  ] as const

  for (const [accept, encoding] of cases) {
    const reply = await fetch(`${origin}/assets/packed.js`, {
      headers: { 'accept-encoding': accept },
      decompress: false,
    } as RequestInit)
    expect(reply.status).toBe(200)
    expect(reply.headers.get('content-encoding')).toBe(encoding)
    const body = Buffer.from(await reply.arrayBuffer())
    const text =
      encoding === 'br'
        ? zlib.brotliDecompressSync(body)
        : encoding === 'gzip'
          ? zlib.gunzipSync(body)
          : body
    expect(text.toString()).toBe(packed_script)
  }
})
