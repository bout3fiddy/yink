// The code against formal/InFlight.tla: once access ends, a request already under way does
// nothing more and tells nothing more. Method: a real server and a paired device. Each request
// is sent again and again. The first time, the device is forgotten in the turn after the first
// check of its access; the next time after the second check; and so on, until a run makes fewer
// checks. So access ends in every wait that the code could have asked after, and a wait that it
// never asked after shows as an answer told, or a change made, to a device forgotten.

import { afterAll, afterEach, expect, jest, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { giphy_key_keep } from '../cli/giphy_key'
import { board_default_id } from '../shared/board_session'
import { gif_made } from '../shared/gif_fixture'
import { guest_header, guest_ttl_ms } from '../shared/multiplayer'
import { png_blank } from '../shared/png'
import { time_real } from '../shared/time'
import { png } from '../simulation/agents/picture'
import { prng_named } from '../simulation/outside/chance'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { claude_listed } from './agent_models'
import { Devices } from './devices'
import { Guests } from './guests'
import { device_sockets_close_one, server_start, socket_minimal } from './http'
import { agents_serve } from './http_agents'
import { HomeFile } from './home_file'
import { guest_socket_track, guests_reset, guests_store } from './http_guest_gate'
import { settings_serve } from './http_settings'
import { whiteboard_route } from './http_whiteboard'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-in-flight-'))
// Over Tailscale, where a key may be sent: from elsewhere, and heard by no one.
const host = 'mac.tail1234.ts.net'
const machine_key = '07'.repeat(32)
const take = '11111111-2222-3333-4444-555555555555'
const checks_max = 24
const entry_page = new TextEncoder().encode('<!doctype html><html><title>B</title></html>')
const kept_env = ['XDG_CONFIG_HOME', 'YINK_GIPHY_PORT'] as const
const env_before = kept_env.map((name) => [name, process.env[name]] as const)

type World = Awaited<ReturnType<typeof world>>
type Kind = {
  // Who asks: a paired device, or a guest let onto the board.
  readonly guest?: boolean
  readonly path: string
  // Its address beyond the path, and what it sends: a GET sends nothing.
  readonly query?: (at: World) => string | Promise<string>
  readonly body?: (at: World) => unknown
  readonly before?: (at: World) => unknown
  // What another person does right after the device is forgotten, which wakes a held read.
  readonly wake?: (at: World) => unknown
}

// Giphy, on this computer: it takes any key, finds nothing, and has one GIF.
const giphy = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: (request) => new URL(request.url).pathname.startsWith('/media/')
    ? new Response(new Uint8Array(gif_made(2, 2, [1, 2].map((fill) => ({ ms: 100, fill })))))
    : Response.json({ data: [] }),
})
const giphy_key = 'giphy0123456789abcdef'

const later = () => new Promise<void>((resolve) => setImmediate(resolve))

function files_read(folder: string): string[] {
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => path.join(one.parentPath, one.name))
    .sort()
    .map((file) => `${file} ${Bun.hash(fs.readFileSync(file))}`)
}

type End = {
  after: number
  asked: number
  gone: boolean
  told: boolean
  on_gone: () => void
  on_asked?: () => void
  on_part?: () => void
}
type Opened = (socket: unknown) => void
type Heard = (socket: unknown, message: string) => void

// A paired device and a guest on the board, whose access ends when `end` says.
function people_let_in(guests: Guests, devices: Devices, board: string, end: End) {
  const token = devices.pair(devices.code())!
  const invite = guests.invite_create(board)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock === 'string') throw new Error(knock)
  guests.admit(board, knock.id)
  const polled = guests.knock_poll(knock.id, knock.secret)
  if (polled?.state !== 'admitted') throw new Error('the guest was not let in')

  // Both are asked for through here: counted, and no one's once access has ended.
  const stands = () => {
    if (end.gone) return false
    end.asked += 1
    if (end.asked === end.after) {
      setImmediate(() => {
        end.gone = true
        end.on_gone()
      })
    }
    return true
  }
  const seen = devices.seen.bind(devices)
  devices.seen = (shown) => (shown === token ? stands() : seen(shown))
  const known = guests.authenticate.bind(guests)
  guests.authenticate = (shown) => shown === polled.token && !stands() ? null : known(shown)
  return { token, guest_token: polled.token }
}

// Reports once the server reads the first chunk of a request body, without disturbing it first.
function body_watch(request: Request, on_part: () => void) {
  const stream = request.body
  if (stream === null) return
  let reported = false
  const reader_open = stream.getReader.bind(stream)
  stream.getReader = ((...args: unknown[]) => {
    const open = reader_open as (...a: unknown[]) => ReadableStreamDefaultReader<Uint8Array>
    const reader = open(...args)
    const read = reader.read.bind(reader)
    reader.read = (async () => {
      const part = await read()
      if (!part.done && !reported) {
        reported = true
        on_part()
      }
      return part
    }) as typeof reader.read
    return reader
  }) as typeof stream.getReader
}

async function server_watched(registry: BoardRegistry, end: End, home_file: HomeFile) {
  // An answer is told in the turn that the route gives it, which is before a client has it.
  const serve = Bun.serve
  let opened: Opened = () => {}
  let heard: Heard = () => {}
  const spied = spyOn(Bun, 'serve').mockImplementation(((options: {
    fetch: (request: Request, server: unknown) => Response | Promise<Response>
    websocket: { open: Opened; message: Heard }
  }) => {
    opened = options.websocket.open
    heard = options.websocket.message
    const answer = options.fetch
    const fetch = async (request: Request, server: unknown) => {
      const watched = request.headers.has('x-in-flight')
      if (watched) body_watch(request, () => end.on_part?.())
      const pending = answer(request, server)
      if (watched) end.on_asked?.()
      const response = await pending
      if (watched) end.told = end.gone
      return response
    }
    return serve({ ...options, fetch } as never)
  }) as never)
  const server = await server_start({
    registry,
    home_file,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    pairing: pairing_create('mac.local', 50041),
    on_fatal: (error) => {
      throw error
    },
  })
  spied.mockRestore()
  // How the server opens a live connection and hears it, at moments of the test's choosing.
  return { server, opened, heard }
}

const header_end = Buffer.from('\r\n\r\n')

// Wait until the full header block has arrived before reading status, length and body.
function response_read(raw: Buffer): { status: number; text: string } | null {
  const split = raw.indexOf(header_end)
  if (split === -1) return null
  const head = raw.subarray(0, split).toString('latin1')
  const whole = Number(/^content-length:\s*(\d+)[ \t]*\r?$/im.exec(head)?.[1] ?? 'NaN')
  if (Number.isNaN(whole)) return null
  const body = raw.subarray(split + header_end.byteLength)
  if (body.byteLength < whole) return null
  const status = Number(/^HTTP\/\d\.\d (\d{3})\b/.exec(head)?.[1] ?? 'NaN')
  return { status, text: body.subarray(0, whole).toString('utf8') }
}

// The body comes in two parts, the second only once the server has read the first:
// access can end between them without depending on a wall-clock delay.
function ask_in_parts(
  port: number,
  route: string,
  body: unknown,
  asker: Record<string, string>,
  end: End,
) {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; text: string }>()
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8')
  const length = payload.byteLength === 0 ? {} : { 'content-length': String(payload.byteLength) }
  const headers = Object.entries({ ...asker, ...length })
  const lines = headers.map(([name, value]) => `${name}: ${value}`).join('\r\n')
  const method = payload.byteLength === 0 ? 'GET' : 'POST'
  const head = `${method} ${route} HTTP/1.1\r\n${lines}\r\n\r\n`
  const line = net.connect(port, '127.0.0.1')
  const chunks: Buffer[] = []
  let settled = false
  const finish = (run: () => void) => {
    if (settled) return
    settled = true
    end.on_part = undefined
    line.destroy()
    run()
  }
  line.on('error', (error) => finish(() => reject(error)))
  line.on('close', () => finish(() => reject(new Error('response ended before its whole body'))))
  line.on('data', (part) => {
    chunks.push(typeof part === 'string' ? Buffer.from(part) : part)
    const answer = response_read(Buffer.concat(chunks))
    if (answer !== null) finish(() => resolve(answer))
  })
  const rest = payload.subarray(1)
  if (rest.byteLength > 0) {
    end.on_part = () => {
      end.on_part = undefined
      setImmediate(() => {
        if (!line.destroyed && line.writable) line.write(rest)
      })
    }
  }
  line.write(Buffer.concat([Buffer.from(head, 'utf8'), payload.subarray(0, 1)]))
  return promise
}

const frame = {
  session: 'a'.repeat(16), width: 2, height: 2,
  png: Buffer.from(png(prng_named(1, 'gif'), 2, 2)).toString('base64'),
}

// A server with one board, one paired device, and the moment that its access ends.
async function world() {
  const root = fs.mkdtempSync(path.join(directory, 'run-'))
  const home = path.join(root, 'home')
  fs.mkdirSync(home)
  // The person's own settings files are out of reach, and what is kept is seen in `left`.
  process.env.XDG_CONFIG_HOME = path.join(home, 'config')
  settings_serve(home, () => later().then(later).then(() => true))
  const guests = guests_reset(new Guests())
  feature_switch(home, 'multiplayer', true)
  feature_switch(home, 'gifs', true)
  process.env.YINK_GIPHY_PORT = String(giphy.port)
  const devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
  const store = HomeFile.open(path.join(root, 'data'), { home })
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const made = registry.create('Posters')
  if (made.kind !== 'created') throw new Error('the board was not made')

  const end: End = { after: 0, asked: 0, gone: false, told: false, on_gone: () => {} }
  const { token, guest_token } = people_let_in(guests, devices, made.session.id, end)
  const { server, opened, heard } = await server_watched(registry, end, store)
  const origin = `http://127.0.0.1:${server.port}`
  const json = { 'content-type': 'application/json' }
  const mac = { authorization: `Bearer ${machine_key}`, ...json }
  const cookie = `tldraw-sync-device=${token}`
  const device = { host, origin: `http://${host}`, cookie, 'x-in-flight': '1', ...json }
  const visitor = { ...device, cookie: 'none=1', [guest_header]: guest_token }
  const send = (route: string, body: unknown, headers: Record<string, string>) =>
    fetch(origin + route, {
      headers,
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    })
  return {
    id: made.session.id,
    registry,
    paired: { devices, token, opened, heard },
    end,
    // What another person has under way meanwhile, over before the server goes.
    aside: [] as Promise<unknown>[],
    root,
    home,
    board: () => {
      const found = registry.board(made.session.id)
      if (found.kind !== 'board') throw new Error('the board is not open')
      return found.board
    },
    as_mac: (route: string, body?: unknown) => send(route, body, mac),
    ask: (route: string, body?: unknown, guest = false) =>
      ask_in_parts(server.port!, route, body, guest ? visitor : device, end),
    // All that a request could leave behind: files, the boards there are and what is on them.
    left: () => [
      ...files_read(home),
      ...[
        store.settings_all(),
        registry.list(),
        registry.todos.read(0),
        registry.workflows().read(),
        registry.starts().shown(),
        registry.board_open(made.session.id)?.native.scene_read().base_sequence,
        registry.board_open(made.session.id)?.events.chat().changes_count,
      ].map((one, at) => `${at} ${JSON.stringify(one)}`),
    ],
    close() {
      server.stop(true)
      // The settings stay open: an answer that comes late still looks at what is left.
      registry.destroy()
      settings_serve(null)
    },
  }
}

const json_of = async (answer: Response | Promise<Response>) =>
  (await (await answer).json()) as Record<string, never>
const asked = () => ({
  kind: 'sketch_notify', request_id: Bun.randomUUIDv7(), text: 'Hello', include_sketch: false,
})
const session = (at: World) => `session=${at.id}`
const version = (route: string) => async (at: World) =>
  `since=${(await json_of(at.as_mac(route))).version}`
const renamed = (at: World) => at.registry.rename(at.id, 'Tides')
const piece = { take, page: 'page:page', phrase: 1, piece: 0, start_ms: 0, end_ms: 0 }

// An agent whose models are asked of its program, which takes a while. None is ever launched.
const agents_listed = (at: World) => agents_serve(
  at.paired.devices,
  () => ({ ended: new Promise(() => {}) }),
  () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: at.home }],
  {
    ask: async () => {
      await later()
      await later()
      return claude_listed([{ value: 'opus', supportedEffortLevels: ['high'] }])
    },
    save: () => true,
    settings: () => '',
    thinking: () => true,
  },
)
const offered = (at: World) => ({
  key: 'an answer s', from: at.id, board: at.id, title: 'Look', task: 'Find why.', model: 'opus',
})

// One of each kind of request that a paired device can have under way.
const kinds: Record<string, Kind> = {
  'the to-dos, held': {
    path: '/api/todos',
    query: version('/api/todos'),
    wake: (at) => at.registry.todos.mute_board(at.id, true, Date.now()),
  },
  'the workflows, held': {
    path: '/api/workflows',
    query: version('/api/workflows'),
    wake: (at) => at.as_mac('/api/workflows', {
      action: 'add', name: 'Read', board: at.id, recipe: 'Read.',
    }),
  },
  'the latest, held': {
    path: '/api/latest', query: version('/api/latest'), wake: (at) => at.registry.create('Tides'),
  },
  'the boards, held': {
    path: '/api/sessions', query: version('/api/sessions'), wake: renamed,
  },
  'the chat, held': {
    path: '/api/whiteboard/chat',
    before: (at) => at.registry.change_members('a'.repeat(64), at.id, 'Kestrel'),
    query: (at) => `${session(at)}&wait=1&since=${at.board().events.chat().changes_count}`,
    wake: (at) => at.as_mac(`/api/whiteboard/event/v2?${session(at)}`, asked()),
  },
  'a take, held': {
    path: '/api/whiteboard/take/view',
    before: (at) => at.board().takes.piece({ ...piece, ids: [], closed: false, audio: '' }),
    query: (at) => `${session(at)}&take=${take}&wait=1&rev=${at.board().takes.view(take)?.rev}`,
    wake: (at) => at.board().takes.stop(take, 10),
  },
  'a take, held by a guest': {
    guest: true,
    path: '/api/whiteboard/take/view',
    before: (at) => at.board().takes.piece({ ...piece, ids: [], closed: false, audio: '' }),
    query: (at) => `${session(at)}&take=${take}&wait=1&rev=${at.board().takes.view(take)?.rev}`,
    wake: (at) => at.board().takes.stop(take, 10),
  },
  'a key for hearing': {
    path: '/api/settings/voice', body: () => ({ hear: 'groq', key: 'gsk_test_0123456789abcdef' }),
  },
  'keeping voice messages': {
    path: '/api/settings/voice-keep', body: () => ({ keep: false }),
  },
  'a key for GIFs': { path: '/api/gifs/key', body: () => ({ key: giphy_key }) },
  'GIFs looked for': {
    path: '/api/gifs',
    before: () => giphy_key_keep(giphy_key),
    // Words asked before are answered without Giphy.
    query: () => `q=${Bun.randomUUIDv7()}`,
  },
  'a GIF taken': { path: '/api/gifs/file', query: () => 'id=cat1' },
  'a GIF to put in words': {
    path: '/api/gifs/words',
    body: () => ({ sheet: frame, cells: [{ x: 0, y: 0, width: 2, height: 2 }] }),
  },
  'a GIF from Giphy to put in words': {
    path: '/api/gifs/words',
    // One taken before is not fetched again.
    body: () => ({ giphy: {
      id: Bun.randomUUIDv7().replaceAll('-', ''), searched: 'cat', title: '', alt: '',
    } }),
  },
  'words to every agent': { path: '/api/settings/prompt', body: () => ({ text: 'Be brief.' }) },
  'words to a board': {
    path: '/api/board/prompt', query: session, body: () => ({ text: 'Be brief.' }),
  },
  'a board made': { path: '/api/sessions', body: () => ({ name: 'Tides' }) },
  'a board renamed': {
    path: '/api/sessions/rename', body: (at) => ({ session: at.id, name: 'Tides' }),
  },
  'a board deleted': { path: '/api/sessions/delete', body: (at) => ({ session: at.id }) },
  'a workflow added': {
    path: '/api/workflows',
    before: agents_listed,
    body: (at) => ({ action: 'add', name: 'Read', board: at.id, recipe: 'Read.' }),
  },
  'the agents offered, held': {
    path: '/api/starts',
    query: version('/api/starts'),
    before: agents_listed,
    wake: (at) => at.registry.starts().press(offered(at)),
  },
  'an agent offered is started': {
    path: '/api/starts', before: agents_listed, body: offered,
  },
  'a to-do added': {
    path: '/api/todos', body: (at) => ({ action: 'mute_board', board: at.id, muted: true }),
  },
  'a picture put': {
    path: '/api/picture',
    query: session,
    body: () => ({ png: Buffer.from(png_blank()).toString('base64') }),
  },
  'a request to an agent': {
    path: '/api/whiteboard/event/v2',
    before: (at) => at.registry.change_members('a'.repeat(64), at.id, 'Kestrel'),
    query: session,
    body: () => asked(),
  },
}

const differs = (before: readonly string[], now: readonly string[]) => [
  ...before.filter((one) => !now.includes(one)).map((one) => `gone: ${one}`),
  ...now.filter((one) => !before.includes(one)).map((one) => `new: ${one}`),
]

// The device is forgotten in the turn after its check number `after`. What it was told and
// what it changed from then on, and whether it was forgotten before the request was over.
async function forgotten(kind: Kind, after: number) {
  const at = await world()
  try {
    await kind.before?.(at)
    const query = (await kind.query?.(at)) ?? ''
    const body = kind.body?.(at)
    let stood: string[] = []
    let woken = false
    const wake = () => {
      if (woken) return
      woken = true
      const done = kind.wake?.(at)
      if (done instanceof Promise) at.aside.push(done)
    }
    at.end.on_gone = () => {
      wake()
      stood = at.left()
    }
    // Woken too where its access never ends, once the server has taken up the request.
    at.end.on_asked = () => {
      if (kind.wake) setImmediate(wake)
    }
    at.end.after = after
    const { status, text } = await at.ask(`${kind.path}?${query}`, body, kind.guest)
    // What another person woke it with is not its own change.
    const changed = at.end.gone && !kind.wake ? differs(stood, at.left()) : []
    const told = at.end.told && status < 400 ? text.slice(0, 200) : ''
    return { checks: at.end.asked, midway: at.end.told, status, told, changed }
  } finally {
    await Promise.allSettled(at.aside)
    at.close()
  }
}

afterEach(() => {
  for (const [name, value] of env_before) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})
afterAll(() => {
  giphy.stop(true)
  fs.rmSync(directory, { recursive: true })
})

for (const [name, kind] of Object.entries(kinds)) {
  test(`access ends midway: ${name}`, async () => {
    const runs = []
    for (let after = 1; after <= checks_max; after += 1) {
      const run = await forgotten(kind, after)
      if (process.env.IN_FLIGHT_SHOW) console.log(name, after, JSON.stringify(run).slice(0, 300))
      runs.push({ after, ...run })
      if (run.checks < after) break
    }
    // With access to the end it is answered, so a refusal above is for access and nothing else.
    expect(runs.pop()).toMatchObject({ status: 200, midway: false })
    expect(runs.some((run) => run.midway)).toBe(true)
    expect(runs.filter((run) => run.told !== '' || run.changed.length > 0)).toEqual([])
  }, 60_000)
}

// A live connection: none opens after access has ended, and one open ends with it, both before
// anything more is read from it.
for (const how of ['removed', 'out of time'] as const) {
  for (const when of ['before it opens', 'while it is open', 'beside one still open'] as const) {
    test(`a guest ${how} ${when} has no live connection`, () => {
      jest.useFakeTimers()
      try {
        jest.setSystemTime(0)
        const guests = guests_reset(new Guests({ ...time_real, elapsed_ms: () => Date.now() }))
        const invite = guests.invite_create(board_default_id)
        const knock = guests.knock(invite.code, 'Sam', [], null)
        if (typeof knock === 'string') throw new Error(knock)
        const guest = guests.admit(board_default_id, knock.id)
        if (typeof guest === 'string') throw new Error(guest)
        const closed: (number | undefined)[] = []
        const open = () => guest_socket_track(guest.id, { close: (code) => closed.push(code) })
        if (when !== 'before it opens') open()
        expect(closed).toEqual([])

        // Out of time beside one still open: its timer is due, and has not yet run.
        if (how === 'removed') guests.kick(board_default_id, guest.id)
        else if (when === 'while it is open') jest.advanceTimersByTime(guest_ttl_ms)
        else jest.setSystemTime(guest_ttl_ms)
        if (when !== 'while it is open') open()
        expect(closed).toEqual(when === 'beside one still open' ? [4002, 4002] : [4002])
      } finally {
        jest.useRealTimers()
        guests_reset()
      }
    })
  }
}

// A device forgotten between its upgrade and its opening: the forget found no connection of it
// to close, so the opening asks again.
test('a device removed before its page opens has no live connection', async () => {
  const at = await world()
  try {
    const id = at.paired.devices.id_of(at.paired.token)!
    at.paired.devices.forget_one(id)
    device_sockets_close_one(id)
    const closed: (number | undefined)[] = []
    const data = {
      session_id: 'forgotten', role: 'draw', board: at.id, parts: false, gzip: false,
      device: id, guest: null,
    }
    const close = (code?: number) => closed.push(code)
    at.paired.opened({ data, readyState: 1, send: () => 0, close })
    expect(closed).toEqual([4001])
    expect(at.board().sessions_count('draw')).toBe(0)
  } finally {
    at.close()
  }
})

// Elapsed time reaches the end of a guest's lease before its timer runs: the next message from its
// live connection is not read, and the connection closes.
test('a guest out of time by the clock, before its timer, has no live connection', async () => {
  const at = await world()
  const now = spyOn(guests_store().time, 'elapsed_ms')
  try {
    const guests = guests_store()
    const invite = guests.invite_create(at.id)
    const knock = guests.knock(invite.code, 'Ada', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    const guest = guests.admit(at.id, knock.id)
    if (typeof guest === 'string') throw new Error(guest)
    const closed: (number | undefined)[] = []
    const data = {
      session_id: 'late', role: 'draw', board: at.id, parts: false, gzip: false,
      device: null, guest: { id: guest.id, name: guest.name },
    }
    const close = (code?: number) => closed.push(code)
    const page = { data, readyState: 1, send: () => 0, close }
    at.paired.opened(page)
    expect(closed).toEqual([])

    const read = spyOn(at.board(), 'session_message')
    now.mockReturnValue(guests.expiry_elapsed_ms(guest.id)!)
    at.paired.heard(page, JSON.stringify({ type: 'ping' }))
    expect(read).not.toHaveBeenCalled()
    expect(closed).toEqual([4002])
    expect(guests.expiry(guest.id)).toBeNull()
  } finally {
    now.mockRestore()
    at.close()
  }
})

// Nor is a guest that only listens sent the board's changes once its lease ends by the clock.
test('a guest out of time by the clock, before its timer, is sent nothing more', async () => {
  const at = await world()
  const now = spyOn(guests_store().time, 'elapsed_ms')
  try {
    const guests = guests_store()
    const invite = guests.invite_create(at.id)
    const knock = guests.knock(invite.code, 'Ada', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    const guest = guests.admit(at.id, knock.id)
    if (typeof guest === 'string') throw new Error(guest)
    const [closed, sent]: [(number | undefined)[], unknown[]] = [[], []]
    const data = {
      session_id: 'quiet', role: 'draw', board: at.id, parts: false, gzip: false,
      device: null, guest: { id: guest.id, name: guest.name },
    }
    const close = (code?: number) => closed.push(code)
    const page = { data, readyState: 1, send: (one: unknown) => sent.push(one), close }
    at.paired.opened(page)
    const room = socket_minimal(page)
    room.send('{"type":"ping"}')
    const heard = sent.length
    expect(heard).toBeGreaterThan(0)

    now.mockReturnValue(guests.expiry_elapsed_ms(guest.id)!)
    room.send('{"type":"ping"}')
    expect(sent).toHaveLength(heard)
    expect(closed).toEqual([4002])
  } finally {
    now.mockRestore()
    at.close()
  }
})

// InFlight Still + Quiet for board members: a removed member's held sound long-poll returns 403
// and never invokes hear_next() / early.hear() after waking.
for (const route of ['take/hear', 'voice/hear'] as const) {
  test(`a removed member cannot receive ${route} audio from its held request`, async () => {
    const time = new VirtualTime()
    const registry = BoardRegistry.open(registry_environment_simulated(time))
    const key = 'a'.repeat(64)
    const owner = 'agent'
    const linked = registry.link(owner)
    if (linked.kind !== 'created') throw new Error(linked.kind)
    const session = linked.session.id
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error(lookup.kind)
    const board = lookup.board
    const hear_spy =
      route === 'take/hear' ? spyOn(board.takes, 'hear_next') : spyOn(board.early, 'hear')

    try {
      const request = new Request(
        `http://localhost/api/whiteboard/${route}?session=${session}&wait=1`,
        {
          headers: {
            authorization: `Bearer ${registry.credential(key, session, owner)}`,
            'x-board-owner': owner,
          },
        },
      )
      const held = whiteboard_route(request, registry, session, key, true)
      expect(hear_spy).toHaveBeenCalledTimes(1)

      const bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8])
      if (route === 'take/hear') {
        expect(
          board.takes.piece({
            take: '0190f3a2-7c1e-7b0a-9d3e-000000000001',
            page: 'page:one',
            phrase: 1,
            piece: 0,
            start_ms: 0,
            end_ms: 1000,
            ids: [],
            closed: true,
            audio: Buffer.from(bytes).toString('base64'),
          }),
        ).toBe('kept')
      } else {
        expect(board.early.put('0190f3a2-7c1e-7b0a-9d3e-000000000002', 0, bytes)).toBe('kept')
      }

      const revision = registry.membership_revision(key, session)
      expect(registry.change_members(key, session, null, 'initial', revision)).toEqual({
        member: null,
      })

      const response = await held
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'access_ended' })
      expect(hear_spy).toHaveBeenCalledTimes(1)
    } finally {
      hear_spy.mockRestore()
      registry.destroy()
    }
  })
}

// Paths not asked for above yet. The list may only shrink: a new path is asked for, not added.
const unasked = [
  '/api/autosend', '/api/devices', '/api/devices/code', '/api/devices/cookie',
  '/api/devices/forget', '/api/devices/forget-one', '/api/devices/name', '/api/devices/pair',
  '/api/direct', '/api/direct/more', '/api/features', '/api/follow', '/api/held',
  '/api/multiplayer', '/api/page-shots', '/api/pairing', '/api/pdf',
  '/api/projects', '/api/projects/delete', '/api/projects/move', '/api/projects/rename',
  '/api/render', '/api/sessions/move', '/api/sessions/order', '/api/settings',
  '/api/settings/agent', '/api/sketches', '/api/status', '/api/telemetry', '/api/update',
  '/api/video', '/api/voice/report',
]

test('every path of the api is asked for above, or is on the list of those not yet', () => {
  const folder = path.join(import.meta.dir, '..')
  const files = ['server', 'shared'].flatMap((name) =>
    fs.readdirSync(path.join(folder, name))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => fs.readFileSync(path.join(folder, name, file), 'utf8')))
  const named = files.flatMap((text) => [...text.matchAll(/'(\/api\/[a-z/-]*[a-z])'/g)])
  const asked_for = Object.values(kinds).map((kind) => kind.path)
  const paths = new Set(named.map((match) => match[1]!))
  expect([...paths].filter((one) => !asked_for.includes(one)).sort()).toEqual(unasked)
})
