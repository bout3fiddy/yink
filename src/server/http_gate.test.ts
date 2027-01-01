import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, expect, test } from 'bun:test'
import { feature_switch } from '../cli/features_kept'
import { HandshakeCore } from '../relay/handshake_core'
import { image_size_bytes_max } from '../shared/constants'
import { png_blank } from '../shared/png'
import { device_cookie, streams_max, type Header } from '../shared/relay_frames'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { sketch_disk, sketch_square } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry, board_idle_close_ms } from './board_registry'
import { Devices } from './devices'
import { Guests } from './guests'
import { server_start } from './http'
import { agents_serve } from './http_agents'
import { guests_reset } from './http_guest_gate'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'
import { RelayCarrier } from './relay_carrier'

const machine_key = '01'.repeat(32)
const handshake = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const lan = '192.168.1.20:50041'
const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
const license = 'tldraw-2026-test/WyJrZXkiXQ.c2ln'
let devices = Devices.open(new SimulatedDisk())

beforeEach(() => {
  devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
})

async function listener(relay_origin?: string, env = registry_environment_simulated(time_real)) {
  const registry = BoardRegistry.open(env)
  const linked = registry.link('test-owner')

  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

  const server = await server_start({
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key,
    canvas_license: license,
    ...(relay_origin ? { relay_origin } : {}),
    static_files: new Map([
      ['/index.html', { bytes: entry_page, type: 'text/html' }],
      ['/assets/app.js', { bytes: new TextEncoder().encode('app()'), type: 'text/javascript' }],
    ]),
    on_fatal: (error) => {
      throw error
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const call = (route: string, init: RequestInit = {}) => fetch(origin + route, init)
  return {
    registry,
    id: linked.session.id,
    call,
    port: server.port,
    close() {
      server.stop(true)
      registry.destroy()
    },
  }
}

function paired(): string {
  const token = devices.pair(devices.code())
  if (token === null) throw new Error('Could not pair.')
  return token
}

async function refused(response: Response, code = 'unpaired') {
  expect(response.status).toBe(403)
  expect(response.headers.get('set-cookie')).toBeNull()
  const body = await response.text()
  expect(body).not.toContain(license)
  if (code !== 'page') expect(JSON.parse(body).code).toBe(code)
}

test('a stranger on the home network sees only how to pair', async () => {
  const board = await listener()
  const host = { host: lan }

  try {
    for (const route of [`/s/${board.id}/draw`, `/s/${board.id}`, '/index.html']) {
      const page = await board.call(route, { headers: host })
      expect(await page.clone().text()).toContain('Pair this device first')
      await refused(page, 'page')
    }

    for (const route of [
      `/api/whiteboard/chat?session=${board.id}`,
      `/api/status?session=${board.id}`,
      `/api/pairing?session=${board.id}`,
      `/api/drawing.json?session=${board.id}`,
      `/api/drawing.png?session=${board.id}`,
      `/api/page-shots?session=${board.id}`,
      '/api/sessions',
      '/api/projects',
      '/api/status?server=1',
    ]) {
      await refused(await board.call(route, { headers: host }))
    }

    const sync = await board.call(`/sync?session=${board.id}`, {
      headers: { ...host, upgrade: 'websocket', origin: `http://${lan}` },
    })
    await refused(sync)

    const framed = await board.call(`/s/${board.id}/draw`, { headers: host })
    expect(framed.headers.get('x-frame-options')).toBe('DENY')
    expect(framed.headers.get('referrer-policy')).toBe('same-origin')
    await framed.arrayBuffer()

    expect((await board.call('/assets/app.js', { headers: host })).status).toBe(200)
  } finally {
    board.close()
  }
})

test('a bearer that is no binding credential is no one; a real binding is an agent', async () => {
  const board = await listener()
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const bearer = (token: string, owner = 'test-owner') => ({
    host: lan,
    authorization: `Bearer ${token}`,
    'x-board-owner': owner,
  })

  try {
    for (const headers of [
      bearer('x'),
      bearer('0'.repeat(64)),
      bearer('0'.repeat(64), 'nobody'),
      { host: lan, authorization: 'Bearer ' },
      { host: lan, authorization: `Bearer ${machine_key}`, 'x-board-owner': 'test-owner' },
    ]) {
      await refused(await board.call(chat, { headers }))
    }

    const credential = board.registry.credential(machine_key, board.id, 'test-owner')
    expect((await board.call(chat, { headers: bearer(credential) })).status).toBe(200)

    const other = board.registry.link('second')
    if (other.kind !== 'created') throw new Error('Missing second board.')
    const elsewhere = `/api/whiteboard/chat?session=${other.session.id}`
    await refused(await board.call(elsewhere, { headers: bearer(credential) }))
  } finally {
    board.close()
  }
})

test('the machine key opens the Mac\'s own routes, and only from the Mac', async () => {
  const board = await listener()
  const key = { authorization: `Bearer ${machine_key}` }

  try {
    const local = await board.call('/api/devices/code', { method: 'POST', headers: key })
    expect(local.status).toBe(200)
    expect((await local.json()).code).toMatch(/^[0-9a-f]{32}$/)

    const remote = await board.call('/api/devices/code', {
      method: 'POST',
      headers: { ...key, host: lan, origin: `http://${lan}` },
    })
    expect(remote.status).toBe(403)
    expect(await remote.text()).not.toMatch(/[0-9a-f]{32}/)
  } finally {
    board.close()
  }
})

test('a paired device comes in by its cookie or header; another page cannot write', async () => {
  const board = await listener()
  const token = paired()
  const chat = `/api/whiteboard/chat?session=${board.id}`

  try {
    for (const headers of [
      { host: lan, cookie: `tldraw-sync-device=${token}` },
      { host: lan, 'x-board-device': token },
      { host: lan, cookie: `other=1; tldraw-sync-device=${token}` },
      { host: lan, cookie: `tldraw-sync-device=${token}`, 'x-board-device': '0'.repeat(64) },
    ] as Record<string, string>[]) {
      expect((await board.call(chat, { headers })).status).toBe(200)
    }

    for (const cookie of [
      `tldraw-sync-device=${token}; tldraw-sync-device=${token}`,
      `tldraw-sync-device=${'0'.repeat(64)}`,
      `tldraw-sync-device=${token.slice(1)}`,
    ]) {
      await refused(await board.call(chat, { headers: { host: lan, cookie } }))
    }

    const event = `/api/whiteboard/event/v2?session=${board.id}`
    for (const origin of [null, 'http://evil.example', `http://${lan}.evil.example`]) {
      const sent = await board.call(event, {
        method: 'POST',
        headers: {
          host: lan,
          cookie: `tldraw-sync-device=${token}`,
          'content-type': 'application/json',
          ...(origin ? { origin } : {}),
        },
        body: '{}',
      })
      await refused(sent, 'foreign_origin')
    }
  } finally {
    board.close()
  }
})

test('over the handshake server nothing is the Mac; only the secure cookie counts', async () => {
  const board = await listener(handshake)
  const token = paired()
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const secure = { cookie: `__Host-tldraw-sync-device=${token}` }

  try {
    for (const headers of [
      {},
      { authorization: `Bearer ${machine_key}` },
      { 'x-board-stage': 'browser-qr' },
      { cookie: `tldraw-sync-device=${token}` },
    ] as Record<string, string>[]) {
      await refused(await board.call(chat, { headers }))
      await refused(await board.call(`/api/pairing?session=${board.id}`, { headers }))
    }

    const code = await board.call('/api/devices/code', {
      method: 'POST',
      headers: { authorization: `Bearer ${machine_key}`, origin: handshake },
    })
    expect(code.status).toBe(403)
    const forget = await board.call('/api/devices/forget', {
      method: 'POST',
      headers: { authorization: `Bearer ${machine_key}`, origin: handshake },
    })
    expect(forget.status).toBe(403)
    expect(devices.paired(token)).toBe(true)

    expect((await board.call(chat, { headers: secure })).status).toBe(200)
    const page = await board.call(`/s/${board.id}/draw`, { headers: secure })
    expect(await page.text()).toContain(`data-canvas-license="${license}"`)

    const event = `/api/whiteboard/event/v2?session=${board.id}`
    const plain = handshake.replace('https', 'http')
    for (const origin of [`http://127.0.0.1:${board.port}`, plain, null]) {
      const sent = await board.call(event, {
        method: 'POST',
        headers: { ...secure, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
        body: '{}',
      })
      await refused(sent, 'foreign_origin')
    }

    const own = { ...secure, 'content-type': 'application/json', origin: handshake }
    const said = await board.call(event, { method: 'POST', headers: own, body: '{}' })
    expect(await said.json()).toMatchObject({ code: 'invalid_request' })
    const deleting = { session: '0'.repeat(16) }
    const gone = await board.call('/api/sessions/delete', {
      method: 'POST',
      headers: own,
      body: JSON.stringify(deleting),
    })
    expect(gone.status).toBe(404)
  } finally {
    board.close()
  }
})

test('relay listener itself rejects plain cookies and cross-site fetches', async () => {
  const board = await listener(handshake)
  const token = paired()
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const secure = { cookie: `__Host-tldraw-sync-device=${token}` }

  try {
    const plain_cookie = await board.call('/api/devices/cookie', {
      method: 'POST',
      headers: {
        cookie: `tldraw-sync-device=${token}`,
        origin: handshake,
        'content-type': 'application/json',
      },
      body: '{}',
    })
    await refused(plain_cookie)

    for (const site of ['same-site', 'cross-site']) {
      const sub = await board.call(chat, {
        headers: { ...secure, 'sec-fetch-site': site, 'sec-fetch-mode': 'cors' },
      })
      await refused(sub, 'foreign_origin')
    }
    const nav = await board.call(`/s/${board.id}/draw`, {
      headers: { ...secure, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' },
    })
    expect(nav.status).toBe(200)
    await nav.arrayBuffer()
  } finally {
    board.close()
  }
})

test('a page opened with a good code pairs once per code, and keeps a secure cookie', async () => {
  const board = await listener(handshake)
  const route = `/s/${board.id}/draw`

  try {
    const code = devices.code()
    const opened = await board.call(`${route}?device=${code}`)
    expect(opened.status).toBe(200)
    const set = opened.headers.get('set-cookie') ?? ''
    expect(set).toMatch(/^__Host-tldraw-sync-device=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax/)
    expect(set).toContain('; Secure')
    expect(set).not.toContain('Domain')
    expect(await opened.text()).toContain(license)

    for (const made of ['0'.repeat(32), 'zz', `${code}0`]) {
      const page = await board.call(`${route}?device=${made}`)
      await refused(page, 'page')
    }

    const next = devices.code()
    await refused(await board.call(`/api/whiteboard/chat?session=${board.id}&device=${next}`))
    expect(devices.pair(next)).not.toBeNull()
  } finally {
    board.close()
  }
})

test('a device the Mac forgets is let in nowhere, and its open pages are closed', async () => {
  const board = await listener()
  const token = paired()
  const headers = { host: lan, cookie: `tldraw-sync-device=${token}` }
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const generation = board.registry.generation
  const sync = `/sync?role=draw&session=${board.id}&sessionId=kept${
    generation === null ? '' : `&generation=${generation}`
  }`
  const live = new (WebSocket as any)(`ws://127.0.0.1:${board.port}${sync}`, {
    headers: { ...headers, origin: `http://${lan}` },
  }) as WebSocket
  const closed = new Promise<string>((resolve) => {
    live.onclose = (event) => resolve(`${event.code} ${event.reason}`)
  })

  try {
    await new Promise((resolve) => (live.onopen = resolve))
    expect((await board.call(chat, { headers })).status).toBe(200)
    const forgot = await board.call('/api/devices/forget', {
      method: 'POST',
      headers: { authorization: `Bearer ${machine_key}` },
    })
    expect(forgot.status).toBe(200)
    expect(await closed).toBe('4001 This device was unpaired.')
    await refused(await board.call(chat, { headers }))
  } finally {
    board.close()
  }
})

test('a request a proxy on the Mac forwarded is never the Mac itself', async () => {
  const board = await listener()
  const local = `localhost:${board.port}`
  const key = { authorization: `Bearer ${machine_key}` }

  try {
    const proxied: Record<string, string>[] = [
      { 'x-forwarded-for': '100.101.102.103' },
      { 'x-forwarded-proto': 'https' },
      { 'x-forwarded-host': 'swadhins-mac-mini.tailb8020a.ts.net' },
      { forwarded: 'for=100.101.102.103' },
      { 'tailscale-user-login': 'someone@example.com' },
    ]
    for (const forwarded of proxied) {
      const headers = { host: local, ...forwarded }
      const page = await board.call(`/s/${board.id}/draw`, { headers })
      expect(await page.text()).toContain('Pair this device first')
      const stage = await board.call(`/api/pairing?session=${board.id}`, {
        headers: { ...headers, 'x-board-stage': 'browser-qr' },
      })
      await refused(stage)
      const code = await board.call('/api/devices/code', {
        method: 'POST',
        headers: { ...headers, ...key, origin: `http://${local}` },
      })
      expect(code.status).toBe(403)
      await code.arrayBuffer()
    }

    const own = await board.call('/api/devices/code', { method: 'POST', headers: key })
    expect(own.status).toBe(200)
    await own.arrayBuffer()
  } finally {
    board.close()
  }
})

test('a page elsewhere, in the Mac\'s own browser, may not write nor go live', async () => {
  const board = await listener()
  const local = `localhost:${board.port}`
  const generation = board.registry.generation
  const live = (origin: string | null, host = local) =>
    new Promise<string>((resolve) => {
      const headers: Record<string, string> = origin === null ? {} : { origin }
      const socket = new (WebSocket as any)(
        `ws://${host}/sync?role=draw&sessionId=probe${
          generation === null ? '' : `&generation=${generation}`
        }`,
        { headers },
      ) as WebSocket
      socket.onopen = () => {
        socket.close()
        resolve('open')
      }
      socket.onerror = () => resolve('refused')
    })

  try {
    for (const origin of ['https://evil.example', 'http://localhost:1', 'null']) {
      expect(await live(origin)).toBe('refused')
      const rename = await board.call('/api/sessions/rename', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ session: board.id, name: 'Taken' }),
      })
      expect(rename.status).toBe(403)
      expect((await rename.json()).code).toBe('foreign_origin')
    }

    const loopback = `127.0.0.1:${board.port}`
    expect(await live(`http://${local}`)).toBe('open')
    expect(await live(`http://${loopback}`, loopback)).toBe('open')
    expect(await live(null)).toBe('open')
    expect(await live(`http://${local}`, loopback)).toBe('refused')
  } finally {
    board.close()
  }
})

test('a request with no path of its own is refused, and the board goes on', async () => {
  const board = await listener()

  try {
    const answer = await new Promise<string>((resolve) => {
      const socket = net.connect(board.port!, '127.0.0.1', () =>
        socket.write('CONNECT a:1 HTTP/1.1\r\nHost: a\r\n\r\n'),
      )
      socket.once('data', (data) => {
        resolve(String(data).split('\r\n')[0]!)
        socket.destroy()
      })
      socket.once('error', () => resolve('error'))
    })
    expect(answer).toContain('400')
    expect((await board.call(`/api/pairing?session=${board.id}`)).status).toBe(200)
  } finally {
    board.close()
  }
})

test('the page pictures reject foreign writes and a device the owner forgot', async () => {
  const board = await listener(handshake)
  const token = paired()
  const headers = { origin: handshake, cookie: `__Host-tldraw-sync-device=${token}` }
  const routes = ['page-shots', 'drawing.png'].map((name) => `/api/${name}?session=${board.id}`)
  try {
    expect(await (await board.call(routes[0]!, { headers })).json()).toEqual({ pages: {} })
    const foreign = { ...headers, origin: 'https://other.invalid' }
    for (const route of routes) {
      await refused(await board.call(route, { method: 'PUT', headers: foreign }), 'foreign_origin')
    }
    expect(devices.forget_one(devices.id_of(token))).toBe(true)
    for (const route of routes) {
      await refused(await board.call(route, { headers }))
      await refused(await board.call(route, { method: 'PUT', headers }))
    }
  } finally {
    board.close()
  }
})

test('forgetting a device while a drawing is being rendered protects the reply', async () => {
  const host = await listener(handshake)
  const token = paired()
  const headers = { origin: handshake, cookie: `__Host-tldraw-sync-device=${token}` }
  try {
    const found = host.registry.board(host.id)
    if (found.kind !== 'board') throw new Error('Missing board')
    const { board } = found
    const hash = board.document_state().hash
    let finish = () => {}
    let started = () => {}
    const waiting = new Promise<void>((done) => (started = done))
    board.image_get = () => new Promise((resolve) => {
      finish = () => resolve({ kind: 'image', bytes: new Uint8Array([5]), document_hash: hash })
      started()
    })
    const reply = host.call('/api/drawing.png?session=' + host.id, { headers })
    await waiting
    expect(devices.forget_one(devices.id_of(token))).toBe(true)
    finish()
    await refused(await reply)
  } finally {
    host.close()
  }
})

test('saved preview addresses cannot reopen a board for a forgotten device', async () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const host = await listener(handshake, env)
  const { registry, id } = host
  const token = paired()
  const headers = { origin: handshake, cookie: `__Host-tldraw-sync-device=${token}` }
  try {
    const disk = env.disk_board(id)
    const seed = sketch_disk([sketch_square('shape:preview', 0)])
    disk.write_atomic('board.snapshot', seed.read('board.snapshot')!)
    const found = registry.board(id)
    if (found.kind !== 'board') throw new Error('Missing board')
    const page = 'page:page'
    const hash = found.board.page_shots.hashes().get(page)!
    expect(found.board.page_shots.put(page, hash, png_blank())).toBe('kept')
    const until = time.now_ms() + board_idle_close_ms
    while (time.run_next(until)) {}
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(id)).toBeNull()
    expect(disk.read('pages.cache')).not.toBeNull()

    const list = '/api/page-shots?session=' + id
    const exact = list + '&page=' + page + '&hash=' + hash
    expect(devices.forget_one(devices.id_of(token))).toBe(true)
    for (const route of [list, exact]) {
      await refused(await host.call(route, { headers }))
      expect(registry.board_open(id)).toBeNull()
    }
    const owner = { ...headers, cookie: `__Host-tldraw-sync-device=${paired()}` }
    const result = await host.call(exact, { headers: owner })
    expect(result.status).toBe(200)
    expect([...new Uint8Array(await result.arrayBuffer())]).toEqual([...png_blank()])
  } finally {
    host.close()
  }
})

test.each([
  [1, 403],
  [image_size_bytes_max + 1, 413],
])('over the relay, refused uploads of %d bytes free all streams: %d', async (size, status) => {
  const host = await listener(handshake)
  const core = new HandshakeCore(handshake)
  core.mac_open()
  const statuses: number[] = []
  const carrier = new RelayCarrier({
    local: `http://127.0.0.1:${host.port}`,
    send: (bytes) => {
      for (const action of core.from_mac(bytes)) {
        if (action.kind === 'head') statuses.push(action.status)
      }
    },
    left: (reason) => { throw new Error(reason) },
  })
  try {
    const headers: Header[] = [
      ['origin', handshake],
      ['cookie', `${device_cookie}=invalid`],
      ['content-type', 'application/json'],
      ['content-length', String(size)],
    ]
    for (let n = 0; n < streams_max; n++) {
      const hit = core.visit({
        method: 'POST', path: `/api/status?session=${host.id}`, headers,
        websocket: false, body: true, ip: '192.0.2.1', origin: handshake, navigates: false,
      })
      if ('id' in hit) {
        for (const a of hit.actions) if (a.kind === 'mac') carrier.heard(a.bytes)
      }
    }
    const deadline = Date.now() + 2000
    while (core.streams_open > 0 && Date.now() < deadline) await Bun.sleep(10)
    expect(core.streams_open).toBe(0)
    expect(statuses).toEqual(Array(streams_max).fill(status))
  } finally {
    carrier.closed()
    host.close()
  }
})

test('over the relay, guest-refused uploads drop their bodies and free all streams', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-guest-relay-'))
  settings_serve(root)
  feature_switch(root, 'multiplayer', true)
  const host = await listener(handshake)
  const guests = guests_reset(new Guests())
  const invite = guests.invite_create(host.id)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock === 'string') throw new Error(knock)
  guests.admit(host.id, knock.id)
  const poll = guests.knock_poll(knock.id, knock.secret)
  if (poll?.state !== 'admitted') throw new Error('guest not admitted')

  const core = new HandshakeCore(handshake)
  core.mac_open()
  const statuses: number[] = []
  const carrier = new RelayCarrier({
    local: `http://127.0.0.1:${host.port}`,
    send: (bytes) => {
      for (const action of core.from_mac(bytes)) {
        if (action.kind === 'head') statuses.push(action.status)
      }
    },
    left: (reason) => { throw new Error(reason) },
  })
  try {
    const headers: Header[] = [
      ['origin', handshake],
      ['x-board-guest', poll.token],
      ['content-type', 'application/json'],
      ['content-length', '16'],
    ]
    for (let n = 0; n < streams_max; n++) {
      const hit = core.visit({
        method: 'POST', path: `/api/todos?session=${host.id}`, headers,
        websocket: false, body: true, ip: '203.0.113.1', origin: handshake, navigates: false,
      })
      if ('id' in hit) {
        for (const a of hit.actions) if (a.kind === 'mac') carrier.heard(a.bytes)
      }
    }
    const deadline = Date.now() + 2000
    while (core.streams_open > 0 && Date.now() < deadline) await Bun.sleep(10)
    expect(core.streams_open).toBe(0)
    expect(statuses).toEqual(Array(streams_max).fill(403))
  } finally {
    carrier.closed()
    host.close()
    guests_reset()
    settings_serve(null)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a page on a tailnet name with a final root dot is licensed', async () => {
  const board = await listener()
  const token = paired()
  try {
    for (const host of ['mac.tail1234.ts.net.', 'mac.tail1234.ts.net']) {
      const page = await board.call(`/s/${board.id}/draw`, {
        headers: { host, cookie: `tldraw-sync-device=${token}` },
      })
      expect(page.status).toBe(200)
      expect(await page.text()).toContain(`data-canvas-license="${license}"`)
    }
    const foreign = await board.call(`/s/${board.id}/draw`, {
      headers: { host: 'mac.tail1234.ts.net.evil.example', cookie: `tldraw-sync-device=${token}` },
    })
    expect(foreign.status).toBe(200)
    expect(await foreign.text()).not.toContain(`data-canvas-license="${license}"`)
  } finally {
    board.close()
  }
})

test('a locally signed stage takeover proof reaches the attach route', async () => {
  const { createHmac } = await import('node:crypto')
  const { takeover_scope } = await import('../shared/takeover_scope')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { takeover_key } = await import('./whiteboard_keys')
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('stage-owner')

  if (linked.kind !== 'created') throw new Error('Could not link the board.')

  const session = linked.session.id
  const server = await server_start({
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key,
    prepare_binding: () => {},
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    on_fatal: (error) => {
      throw error
    },
  })

  try {
    const origin = `http://127.0.0.1:${server.port}`
    const proof = createHmac('sha256', takeover_key(machine_key, registry.generation))
      .update(takeover_scope('inspect', session, 'next-owner', ''))
      .digest('hex')
    const body = JSON.stringify({ session, owner: 'next-owner', protocol: whiteboard_protocol })
    const stage = (token: string) =>
      fetch(`${origin}/api/whiteboard/stage-inspect?session=${session}`, {
        method: 'POST',
        body,
        headers: {
          authorization: `Bearer ${token}`,
          origin,
          'content-type': 'application/json',
          'content-length': `${Buffer.byteLength(body)}`,
        },
      })

    const plan = await stage(proof)
    expect(plan.status).toBe(200)
    expect(await plan.json()).toMatchObject({ session, workflow_version: 1 })
    expect((await stage('b'.repeat(64))).status).toBe(403)
  } finally {
    await server.stop(true)
    registry.destroy()
  }
})

test('a root-dotted localhost is still the board computer', async () => {
  const board = await listener()
  try {
    expect((await board.call('/index.html')).status).toBe(200)
    for (const host of [`localhost.:${board.port}`, `127.0.0.1.:${board.port}`]) {
      const dotted = await board.call('/index.html', { headers: { host } })
      expect(dotted.status).toBe(200)
    }
  } finally {
    board.close()
  }
})
