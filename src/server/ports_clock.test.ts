// Clock.tla. Elapsed (monotonic) time for how long, wall time for dates only, and a strictly
// increasing counter for order. States the Time port and clock-sensitive server interfaces.

import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { StagePreviewCache } from '../client/stage_preview_cache'
import { HandshakeCore } from '../relay/handshake_core'
import { board_default_id } from '../shared/board_session'
import { save_delay_ms_max } from '../shared/constants'
import { guest_ttl_ms, invite_ttl_ms } from '../shared/multiplayer'
import { frame, frame_encode } from '../shared/relay_frames'
import { hearer_fresh_ms } from '../shared/take'
import { time_real, type Time, type TimerHandle } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { sketch_stroke, sketch_write } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { BoardRegistry, board_idle_close_ms } from './board_registry'
import { BoardTakes } from './board_takes'
import { Devices, device_code_ms, seen_keep_ms } from './devices'
import { Guests, type GuestSession, type KnockPoll, type KnockStarted } from './guests'
import { socket_minimal } from './http'
import { guest_lease_holds, guest_socket_track, guests_reset } from './http_guest_gate'
import { multiplayer_route } from './http_multiplayer'
import { pairing_create } from './pairing'
import { PortMap, way_lifetime_s } from './port_map'
import { Router } from './port_router_fixture'

// The target Time port in src/shared/time.ts and VirtualTime in src/simulation/virtual_time.ts.
type PortTime = Omit<Time, 'timeout_set'> & {
  elapsed_ms(): number
  order_next(): number
  timeout_set(callback: () => void, delay_ms: number, unref?: boolean): TimerHandle
}

type PortVirtualTime = Omit<VirtualTime, 'timeout_set'> &
  PortTime & {
    wall_step(delta_ms: number): void
    advance(duration_ms: number): void
  }

type PortGuestSession = GuestSession & { readonly admitted_order: number }

type PortGuests = {
  readonly time: PortTime
  sweep(): void
  invite_create(board: string): { code: string; expires_ms: number }
  invite_board(code: unknown): string | null
  knock(
    code: unknown,
    raw_name: unknown,
    agent_names: readonly string[],
    owner_name: string | null,
  ): KnockStarted | 'invalid_code' | 'invalid_name' | 'full'
  knock_poll(id: unknown, secret: unknown): KnockPoll | null
  admit(board: string, knock_id: unknown): PortGuestSession | 'missing' | 'full'
  authenticate(token: string | null): PortGuestSession | null
  expiry(guest_id: string): number | null
  expiry_elapsed_ms(guest_id: string): number | null
}

type PortDevices = {
  readonly time: PortTime
  code(): string
  pair(code: unknown, guess?: string): string | null
  admitted(): { devices: string[]; codes: [string, number][] }
  seen(token: string | null): boolean
  list(token: string | null): { paired_ms: number; seen_ms: number; this: boolean }[]
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

function port_time_of(clock: Time): PortTime {
  const candidate = clock as Partial<PortTime>
  expect(typeof candidate.now_ms).toBe('function')
  expect(typeof candidate.elapsed_ms).toBe('function')
  expect(typeof candidate.order_next).toBe('function')
  expect(typeof candidate.timeout_set).toBe('function')
  expect(typeof candidate.timeout_clear).toBe('function')
  return candidate as PortTime
}

function virtual_port_time(): PortVirtualTime {
  const clock = new VirtualTime() as unknown as Partial<PortVirtualTime>
  port_time_of(clock as Time)
  expect(typeof clock.wall_step).toBe('function')
  expect(typeof clock.advance).toBe('function')
  return clock as PortVirtualTime
}

function port_guests_open(clock: PortTime): PortGuests {
  const guests = new (Guests as unknown as new (time: PortTime) => Partial<PortGuests>)(clock)
  expect(guests.time).toBe(clock)
  expect(typeof guests.expiry_elapsed_ms).toBe('function')
  return guests as PortGuests
}

function port_devices_open(disk: SimulatedDisk, clock: PortTime): PortDevices {
  const open = Devices.open as unknown as (d: SimulatedDisk, t: PortTime) => Partial<PortDevices>
  const devices = open(disk, clock)
  expect(devices.time).toBe(clock)
  return devices as PortDevices
}

function guest_admit(guests: PortGuests, board: string, name: string) {
  const invite = guests.invite_create(board)
  const knock = guests.knock(invite.code, name, [], null)
  if (typeof knock === 'string') throw new Error(knock)
  const session = guests.admit(board, knock.id)
  if (typeof session === 'string') throw new Error(session)
  const polled = guests.knock_poll(knock.id, knock.secret)
  if (polled?.state !== 'admitted') throw new Error('guest was not admitted')
  return { session, token: polled.token }
}

function stalled_clock(base: PortVirtualTime) {
  let lag_ms = 0
  const clock: PortTime = {
    now_ms: () => base.now_ms(),
    elapsed_ms: () => base.elapsed_ms() + lag_ms,
    order_next: () => base.order_next(),
    timeout_set: (cb, delay_ms, unref) => base.timeout_set(cb, delay_ms, unref),
    timeout_clear: (handle) => base.timeout_clear(handle),
  }
  return { clock, stall_by: (ms: number) => (lag_ms += ms) }
}

function json_request(url: string, method = 'GET', body?: unknown): Request {
  const encoded = body === undefined ? null : JSON.stringify(body)
  return new Request(url, {
    method,
    ...(encoded === null
      ? {}
      : {
          headers: {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(encoded)),
          },
          body: encoded,
        }),
  })
}

afterEach(() => {
  guests_reset()
})

// Passes today: VirtualTime already fires due timers in creation order and honours cancellation.
test('VirtualTime run_next fires timers in creation order and honours timeout_clear', () => {
  const time = new VirtualTime()
  const order: string[] = []
  const cancelled = time.timeout_set(() => order.push('cancelled'), 10)
  time.timeout_set(() => order.push('first'), 10)
  time.timeout_set(() => order.push('second'), 10)
  time.timeout_clear(cancelled)

  const until = time.now_ms() + 10
  expect(time.run_next(until)).toBe(true)
  expect(time.run_next(until)).toBe(true)
  expect(time.run_next(until)).toBe(false)
  expect(order).toEqual(['first', 'second'])
})

// Passes today: HandshakeCore already takes time as a parameter and rejects overlong code life.
test('HandshakeCore judges pairing codes only on passed-in time and bounds advertised life', () => {
  const core = new HandshakeCore('https://mac.tldraw-sync.com')
  const digest = sha256('a'.repeat(32))
  const visit = {
    method: 'GET',
    path: '/draw',
    headers: [] as [string, string][],
    websocket: false,
    body: false,
    ip: '127.0.0.1',
    origin: null,
    navigates: true,
    key_digest: null,
    code_digest: digest,
  }
  core.mac_open()
  core.from_mac(
    frame_encode({ type: frame.app, id: 0, app: 'b'.repeat(64), generation: null }),
    1000,
  )
  const advertised = frame_encode({
    type: frame.keys,
    id: 0,
    devices: [],
    codes: [[digest, 1000 + 600_000]],
  })
  core.from_mac(advertised, 1000)
  expect('id' in core.visit(visit, 1000 + 599_999)).toBe(true)
  expect('refused' in core.visit(visit, 1000 + 600_000)).toBe(true)
})

test('time_real provides monotonic elapsed_ms, strict order_next, wall now_ms, and unref', () => {
  const clock = port_time_of(time_real)
  const e1 = clock.elapsed_ms()
  const e2 = clock.elapsed_ms()
  expect(Number.isSafeInteger(e1) && e1 >= 0).toBe(true)
  expect(Number.isSafeInteger(e2) && e2 >= e1).toBe(true)

  const [o1, o2, o3] = [clock.order_next(), clock.order_next(), clock.order_next()]
  expect(Number.isSafeInteger(o1) && o1 > 0).toBe(true)
  expect(o2).toBeGreaterThan(o1)
  expect(o3).toBeGreaterThan(o2)

  const handle = clock.timeout_set(() => {}, 60_000, true)
  clock.timeout_clear(handle)
})

test('VirtualTime keeps elapsed_ms and timers independent of wall_step while advance moves', () => {
  const time = virtual_port_time()
  const wall0 = time.now_ms()
  expect(time.elapsed_ms()).toBe(0)
  expect([time.order_next(), time.order_next()]).toEqual([1, 2])

  let fired = 0
  time.timeout_set(() => {
    fired += 1
  }, 5_000)

  time.wall_step(-60_000)
  expect(time.now_ms()).toBe(wall0 - 60_000)
  expect(time.elapsed_ms()).toBe(0)
  expect(time.order_next()).toBe(3)
  expect(fired).toBe(0)

  time.wall_step(120_000)
  expect(time.now_ms()).toBe(wall0 + 60_000)
  expect(time.elapsed_ms()).toBe(0)
  expect(fired).toBe(0)

  time.advance(4_999)
  expect(time.elapsed_ms()).toBe(4_999)
  expect(time.now_ms()).toBe(wall0 + 60_000 + 4_999)
  expect(fired).toBe(0)

  time.advance(1)
  expect(time.elapsed_ms()).toBe(5_000)
  expect(fired).toBe(1)
})

test('Board dirty-save deadline uses elapsed time across backward and forward steps', async () => {
  const time = virtual_port_time()
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ time, disk })
  const stroke = (id: string, x: number) =>
    sketch_stroke(id, x, 0, [
      [0, 0],
      [10, 10],
    ])
  try {
    sketch_write(board['room'], (store) => store.put(stroke('shape:one', 0)))
    time.wall_step(-60_000)
    sketch_write(board['room'], (store) => store.put(stroke('shape:two', 20)))
    time.wall_step(120_000)
    sketch_write(board['room'], (store) => store.put(stroke('shape:three', 40)))
    time.advance(save_delay_ms_max)
    expect(board.document_state().shapes_count).toBe(3)
  } finally {
    board.destroy()
  }
  const reopened = Board.open({ time, disk })
  try {
    expect(reopened.document_state().shapes_count).toBe(3)
  } finally {
    reopened.destroy()
  }
})

test('BoardRegistry idle eviction uses elapsed time across backward and forward wall steps', () => {
  const time = virtual_port_time()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const created = registry.create('Quiet board')
    if (created.kind !== 'created') throw new Error('board was not created')
    const id = created.session.id
    expect(registry.board(id).kind).toBe('board')

    time.wall_step(-60 * 60_000)
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(id)).not.toBeNull()

    time.wall_step(2 * 60 * 60_000)
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(id)).not.toBeNull()

    time.advance(board_idle_close_ms)
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(id)).toBeNull()
  } finally {
    registry.destroy()
  }
})

test('people chat visibility uses order_next across same-ms events and wall steps', async () => {
  const time = virtual_port_time()
  const guests = port_guests_open(time)
  guests_reset(guests as unknown as Guests)
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const created = registry.create('Private chat')
    if (created.kind !== 'created') throw new Error('board was not created')
    const id = created.session.id
    const url = new URL(`http://board.local/api/multiplayer/chat?session=${id}`)
    const base = {
      registry,
      home: null,
      secure: false,
      pairing: pairing_create('127.0.0.1', 5173),
      handshake_origin: null,
      get now_ms() {
        return time.now_ms()
      },
    }
    const post = (text: string) =>
      multiplayer_route(json_request(url.href, 'POST', { text }), url, {
        ...base,
        owner: true,
        guest: null,
      })
    const read = async (guest: GuestSession | null) => {
      const res = await multiplayer_route(json_request(url.href), url, {
        ...base,
        owner: guest === null,
        guest,
      })
      expect(res.status).toBe(200)
      return ((await res.json()) as { messages: { text: string }[] }).messages.map((m) => m.text)
    }

    expect((await post('Before in same ms')).status).toBe(200)
    const g1 = guest_admit(guests, id, 'Sam')
    expect(Number.isSafeInteger(g1.session.admitted_order) && g1.session.admitted_order > 0).toBe(
      true,
    )
    expect((await post('After in same ms')).status).toBe(200)
    expect(await read(g1.session)).toEqual(['After in same ms'])

    // Wall clock moves backward: earlier messages carry newer wall timestamps than g2's admission.
    time.wall_step(-10 * 60_000)
    const g2 = guest_admit(guests, id, 'Lee')
    expect((await post('After backward step')).status).toBe(200)

    expect(await read(g1.session)).toEqual(['After in same ms', 'After backward step'])
    expect(await read(g2.session)).toEqual(['After backward step'])
    expect(await read(null)).toEqual([
      'Before in same ms',
      'After in same ms',
      'After backward step',
    ])
  } finally {
    registry.destroy()
  }
})

test('admit and poll return the same expiry when only the wall millisecond has ticked', () => {
  const time = new VirtualTime()
  const guests = new Guests(time)
  const invite = guests.invite_create(board_default_id)
  const knock = guests.knock(invite.code, 'Sam', [], null)
  if (typeof knock === 'string') throw Error(knock)
  const admitted = guests.admit(board_default_id, knock.id)
  if (typeof admitted === 'string') throw Error(admitted)
  time.wall_step(1)
  const poll = guests.knock_poll(knock.id, knock.secret)
  if (poll?.state !== 'admitted') throw Error('expected admission')
  expect(poll.guest).toEqual(admitted)
  expect(guests.expiry(admitted.id)).toBe(admitted.admitted_ms + guest_ttl_ms)
  expect(guests.expiry_elapsed_ms(admitted.id)).toBe(guest_ttl_ms)
})

test('guest lease runs on elapsed time and ignores backward and forward wall-clock steps', () => {
  const time = virtual_port_time()
  const guests = port_guests_open(time)
  guests_reset(guests as unknown as Guests)

  const { session, token } = guest_admit(guests, board_default_id, 'Sam')
  expect(guests.expiry_elapsed_ms(session.id)).toBe(guest_ttl_ms)
  const closed: (number | undefined)[] = []
  guest_socket_track(session.id, { close: (code) => closed.push(code) })

  time.wall_step(-30 * 60_000)
  expect(closed).toEqual([])
  expect(guest_lease_holds(session.id)).toBe(true)
  expect(guests.authenticate(token)).not.toBeNull()

  time.wall_step(8 * 60 * 60_000)
  expect(closed).toEqual([])
  expect(guest_lease_holds(session.id)).toBe(true)
  expect(guests.authenticate(token)).not.toBeNull()

  time.advance(guest_ttl_ms - 1)
  expect(closed).toEqual([])
  expect(guests.expiry_elapsed_ms(session.id)).toBe(guest_ttl_ms)

  time.advance(1)
  expect(closed).toEqual([4002])
  expect(guests.expiry(session.id)).toBeNull()
  expect(guests.expiry_elapsed_ms(session.id)).toBeNull()
  expect(guests.authenticate(token)).toBeNull()
})

test('expired guest socket is closed before inbound edits, outbound frames, or late opens', () => {
  const base = virtual_port_time()
  const { clock, stall_by } = stalled_clock(base)
  const guests = port_guests_open(clock)
  guests_reset(guests as unknown as Guests)

  const out = guest_admit(guests, board_default_id, 'Sam')
  const inbound = guest_admit(guests, board_default_id, 'Lee')
  const late = guest_admit(guests, board_default_id, 'Kai')

  const [out_closed, out_sent]: [(number | undefined)[], unknown[]] = [[], []]
  const out_socket = {
    readyState: WebSocket.OPEN as number,
    send: (frame: unknown) => out_sent.push(frame),
    close: (code?: number) => out_closed.push(code),
  }
  guest_socket_track(out.session.id, out_socket)
  const room = socket_minimal(out_socket, {
    parts: false,
    gzip: false,
    guest: { id: out.session.id, name: out.session.name },
  })
  room.send('{"type":"ping"}')
  expect(out_sent).toHaveLength(1)

  const in_closed: (number | undefined)[] = []
  guest_socket_track(inbound.session.id, { close: (code) => in_closed.push(code) })
  expect(guest_lease_holds(inbound.session.id)).toBe(true)

  // Elapsed time reaches the lease deadline before any scheduled timer callback runs.
  stall_by(guest_ttl_ms)

  room.send('{"type":"ping"}')
  expect(out_sent).toHaveLength(1)
  expect(out_closed).toEqual([4002])
  expect(guests.expiry(out.session.id)).toBeNull()

  expect(guest_lease_holds(inbound.session.id)).toBe(false)
  expect(in_closed).toEqual([4002])
  expect(guests.expiry(inbound.session.id)).toBeNull()

  const late_closed: (number | undefined)[] = []
  guest_socket_track(late.session.id, { close: (code) => late_closed.push(code) })
  expect(late_closed).toEqual([4002])
  expect(guests.expiry(late.session.id)).toBeNull()
})

test('guest invites and knocks expire on elapsed time across wall-clock steps', () => {
  const time = virtual_port_time()
  const guests = port_guests_open(time)

  const invite = guests.invite_create(board_default_id)
  time.wall_step(60 * 60_000)
  expect(guests.invite_board(invite.code)).toBe(board_default_id)

  time.wall_step(-2 * 60 * 60_000)
  time.advance(invite_ttl_ms - 1)
  expect(guests.invite_board(invite.code)).toBe(board_default_id)
  time.advance(1)
  expect(guests.invite_board(invite.code)).toBeNull()

  const inv2 = guests.invite_create(board_default_id)
  const knock = guests.knock(inv2.code, 'Sam', [], null)
  if (typeof knock === 'string') throw new Error(knock)
  time.wall_step(-60 * 60_000)
  time.advance(invite_ttl_ms)
  expect(guests.knock_poll(knock.id, knock.secret)).toBeNull()
})

test('Devices pairing codes expire permanently on elapsed time across wall-clock steps', () => {
  const time = virtual_port_time()
  const disk = new SimulatedDisk()
  const devices = port_devices_open(disk, time)

  // Backward step before expiry never extends a code past its elapsed lifetime.
  const c1 = devices.code()
  time.wall_step(-60 * 60_000)
  time.advance(device_code_ms)
  expect(devices.admitted().codes).toEqual([])
  expect(devices.pair(c1)).toBeNull()

  // Backward step after observed expiry never revives a code.
  const c2 = devices.code()
  time.advance(device_code_ms)
  expect(devices.admitted().codes).toEqual([])
  time.wall_step(-2 * 60 * 60_000)
  expect(devices.pair(c2)).toBeNull()
  expect(devices.admitted().codes).toEqual([])

  // Forward step never expires a live code early; advertised deadline matches remaining elapsed.
  const c3 = devices.code()
  time.wall_step(2 * 60 * 60_000)
  const advertised = devices.admitted().codes
  expect(advertised).toEqual([[sha256(c3), Math.floor(time.now_ms()) + device_code_ms]])

  let writes = 0
  const write = disk.write_atomic.bind(disk)
  disk.write_atomic = (name, bytes) => {
    writes += 1
    write(name, bytes)
  }
  const token = devices.pair(c3, 'iPad')
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  expect(devices.list(token)[0]?.paired_ms).toBe(Math.floor(time.now_ms()))
  writes = 0

  // Wall step forward updates seen_ms display date without bypassing the elapsed write throttle.
  time.wall_step(2 * seen_keep_ms)
  expect(devices.seen(token)).toBe(true)
  expect(writes).toBe(0)
  expect(devices.list(token)[0]?.seen_ms).toBe(Math.floor(time.now_ms()))

  time.advance(seen_keep_ms)
  expect(devices.seen(token)).toBe(true)
  expect(writes).toBe(1)
})

test('BoardTakes and StagePreviewCache measure retention on elapsed time across wall steps', () => {
  const time = virtual_port_time()
  const takes = new BoardTakes(new SimulatedDisk(), time)
  const take_id = '11111111-2222-3333-4444-555555555555'
  expect(takes.hear_next()).toBeNull()
  expect(
    takes.piece({
      take: take_id,
      page: 'page:page',
      phrase: 1,
      piece: 0,
      start_ms: 0,
      end_ms: 0,
      ids: [],
      closed: false,
      audio: '',
    }),
  ).toBe('kept')

  time.wall_step(60 * 60_000)
  expect(takes.view(take_id)?.hearing).toBe(true)
  time.advance(hearer_fresh_ms + 1)
  expect(takes.view(take_id)?.hearing).toBe(false)

  const cache = new StagePreviewCache(time)
  try {
    cache.remember('default', 'a'.repeat(16), new Blob(['png']))
    time.wall_step(60 * 60_000)
    expect(cache.candidate('default')).toBeDefined()
    time.advance(120_000)
    expect(cache.candidate('default')).toBeUndefined()
  } finally {
    cache.clear()
  }
})

test('a fractional frame and its tie are due at the same simulated instant', () => {
  const time = new VirtualTime()
  const at = time.now_ms() + 1000 / 30
  const frames: number[] = []
  time.timeout_set(() => frames.push(1), 1000 / 30)
  time.timeout_set(() => frames.push(2), 1000 / 30)
  expect(time.run_next(at)).toBe(true)
  expect(time.run_next(time.now_ms())).toBe(true)
  expect(time.run_next(at)).toBe(false)
  expect(frames).toEqual([1, 2])
})

test('admission and message order stay off the wire', async () => {
  const time = new VirtualTime()
  const guests = guests_reset(new Guests(time))
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const made = registry.create('People')
    if (made.kind !== 'created') throw Error(made.kind)
    const board = made.session.id
    const base = {
      registry, home: null, secure: false, pairing: pairing_create('127.0.0.1', 5173),
      handshake_origin: null, owner: true, guest: null,
    }
    const route = async (path: string, body?: unknown, guest: GuestSession | null = null) => {
      const url = new URL(`http://board.local/api/multiplayer/${path}?session=${board}`)
      const request = json_request(url.href, body === undefined ? 'GET' : 'POST', body)
      const reply = await multiplayer_route(request, url, { ...base, guest, owner: !guest })
      expect(reply.status).toBe(200)
      return reply.json()
    }
    const { code } = guests.invite_create(board)
    const knock = guests.knock(code, 'Sam', [], null)
    if (typeof knock === 'string') throw Error(knock)
    const admitted = await route('admit', { knock_id: knock.id })
    const polled = await route('knock/poll', { id: knock.id, secret: knock.secret })
    const session = guests.session(admitted.guest.id)!
    const me = await route('me', undefined, session)
    await route('chat', { text: 'Hello' })
    const chat = await route('chat')
    const visible = {
      id: session.id, board, name: 'Sam',
      admitted_ms: time.now_ms(), expires_ms: time.now_ms() + guest_ttl_ms,
    }
    expect(admitted.guest).toEqual(visible)
    expect(polled.guest).toEqual(visible)
    expect(me.guest).toEqual(visible)
    expect(chat.guests).toEqual([visible])
    expect(Object.keys(chat.messages[0]).sort()).toEqual([
      'author_id', 'author_kind', 'author_name', 'created_at_ms', 'id', 'text',
    ])
  } finally {
    registry.destroy()
  }
})

test('a reopened device keeps only the remaining wait before its next seen write', () => {
  const disk = new SimulatedDisk()
  const first = new VirtualTime()
  first.advance(123)
  const devices = Devices.open(disk, first)
  const token = devices.pair(devices.code())
  const restarted = new VirtualTime()
  restarted.wall_step(first.now_ms() + seen_keep_ms - 1 - restarted.now_ms())
  const opened = Devices.open(disk, restarted)
  restarted.wall_step(seen_keep_ms)
  expect(opened.seen(token)).toBe(true)
  expect(Devices.open(disk).list(token)[0]?.seen_ms).toBe(first.now_ms())
  restarted.advance(1)
  expect(opened.seen(token)).toBe(true)
  expect(Devices.open(disk).list(token)[0]?.seen_ms).toBe(restarted.now_ms())
})

test('router renewal follows elapsed time and cleanup reopens from a wall date', async () => {
  const time = new VirtualTime()
  const router = new Router(['pcp'])
  const map = new PortMap({ ...router.deps(), time })
  await map.look()
  const way = await map.open(50_000, '8.8.4.4')
  if (!way) throw Error('expected a mapping')
  const renew_ms = way_lifetime_s * 500
  const asked = router.asked.length
  time.wall_step(4 * renew_ms)
  time.advance(renew_ms - 1)
  expect(await map.renew(way)).toBe(true)
  expect(router.asked).toHaveLength(asked)
  time.wall_step(-8 * renew_ms)
  time.advance(1)
  expect(await map.renew(way)).toBe(true)
  expect(router.asked).toHaveLength(asked + 1)
  router.silent = true
  await map.close(way)
  await map.close_all()
  expect(JSON.parse(router.kept!)[0].since_ms).toBe(time.now_ms())

  const after = new VirtualTime()
  after.wall_step(time.now_ms() + 4 * renew_ms - 1 - after.now_ms())
  const next = new PortMap({ ...router.deps(), time: after })
  await next.recover()
  expect(JSON.parse(router.kept!)).toHaveLength(1)
  await next.close_all()
  after.advance(1)
  const last = new PortMap({ ...router.deps(), time: after })
  await last.recover()
  expect(JSON.parse(router.kept!)).toEqual([])
  await last.close_all()
})
