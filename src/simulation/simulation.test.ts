// A failure names its seed. Replay exactly that run
// with `SEED=<seed> bun test simulation`.

import { expect, test } from 'bun:test'
import type { TLDrawShape, TLShape } from 'tldraw'
import { Board } from '../server/board'
import { assert } from '../shared/assert'
import { restart_clock_jump, save_delay_ms_max } from '../shared/constants'
import { document_hash } from '../shared/document_hash'
import { segments_free } from '../shared/ink_points'
import { shape_as_guest, type GuestStamp } from '../shared/multiplayer'
import { Prng } from './prng'
import { push_committed, SimulatedClient, type Connection } from './simulated_client'
import { SimulatedDisk } from './simulated_disk'
import { simulate, type Stats } from './simulator'
import { sketch_square, sketch_stroke } from './test_sketch'
import { globals_install, microtasks_drain, VirtualTime } from './virtual_time'

const seed_fixed = process.env.SEED === undefined ? null : Number(process.env.SEED)
// Every seed runs at random, as before. The crash at each write is replayed on eight of them:
// those with the rare refusals (10, 14, 35) and heard phrases (18, 23, 25).
const seeds_all = seed_fixed !== null ? [seed_fixed]
  : Array.from({ length: Number(process.env.SEEDS ?? 40) }, (_, seed) => seed)
const seeds = seed_fixed !== null ? [seed_fixed]
  : process.env.SEEDS === undefined ? [0, 1, 10, 14, 18, 23, 25, 35] : seeds_all
const steps_count = Number(process.env.STEPS ?? 300)

async function simulate_seed(seed: number) {
  try {
    return await simulate({ seed, steps_count })
  } catch (error) {
    throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error })
  }
}

test('the same seed replays the same run', async () => {
  const seed = seed_fixed ?? 7
  const first = await simulate_seed(seed)
  const second = await simulate_seed(seed)
  expect(second.trace_hash).toBe(first.trace_hash)
  expect(second.stats).toEqual(first.stats)
}, 120_000)

test('different seeds explore different runs', async () => {
  const first = await simulate_seed(1)
  const second = await simulate_seed(2)
  expect(second.trace_hash).not.toBe(first.trace_hash)
}, 120_000)

test('every seed keeps fidelity, durability, convergence and liveness', async () => {
  const total: Record<string, number> = {}
  for (const seed of seeds_all) {
    const { stats } = await simulate_seed(seed)
    for (const [name, count] of Object.entries(stats)) total[name] = (total[name] ?? 0) + count
  }
  console.log('simulation totals', total)

  // The invariants mean nothing if the faults never happened. Check the runs were not idle.
  if (seed_fixed === null) {
    for (const name of Object.keys(total) as Array<keyof Stats>) {
      expect(total[name], `${name} happened at least once`).toBeGreaterThan(0)
    }
  }
}, 120_000)

test('a crash at each durable write of a recorded run keeps every check', async () => {
  const steps = [
    'draw', 'send', 'edit', 'talk', 'undo', 'restart', 'resend', 'retry', 'talk',
  ] as const
  let crashes = 0
  for (const seed of seeds) {
    const { writes, replies } = await simulate({ seed, steps })
    expect(writes).toContain('board.snapshot')
    expect(writes).toContain('native.journal')
    expect(writes).toContain('events.state')
    expect(writes).toContain('takes.state')
    expect(writes).toContain('drawing.image')
    expect(replies).toContain('push')
    expect(replies).toContain('revert')
    for (const [index, name] of writes.entries()) {
      for (const when of ['before', 'after'] as const) {
        const where = `seed ${seed}, ${when} write ${index} (${name})`
        try {
          const run = await simulate({ seed, steps, crash: { index, when } })
          expect(run.stats.crashes_during_write).toBe(1)
          expect(run.at_crash).toEqual(writes.slice(0, index + Number(when === 'after')))
          crashes += 1
        } catch (error) {
          throw new Error(where, { cause: error })
        }
      }
    }
  }
  expect(crashes).toBeGreaterThan(0)
  console.log(`checked ${crashes} crashes across ${seeds.length} seeds`)
}, 120_000)

test('a reply lost after its commit is retried and lands once', async () => {
  const seed = seed_fixed ?? 7
  const steps = [
    'draw', 'send', 'edit', 'talk', 'restart', 'resend', 'retry', 'talk', 'undo',
  ] as const
  const { replies } = await simulate({ seed, steps })
  for (const kind of ['push', 'receipt', 'edit', 'revert', 'piece', 'upload'] as const) {
    const lose_reply = replies.indexOf(kind)
    expect(lose_reply).toBeGreaterThanOrEqual(0)
    const run = await simulate({ seed, steps, lose_reply })
    expect(run.lost).toBe(kind)
    expect(run.writes.filter((name) => name === 'events.state')).toHaveLength(1)
    expect(run.writes.filter((name) => name === 'takes.state')).toHaveLength(1)
    expect(run.stats.pieces_kept).toBe(kind === 'piece' ? 1 : 2)
    expect(run.receipts).toBe(kind === 'receipt' ? 1 : 2)
    expect(run.stats.agent_written).toBe(kind === 'edit' ? 0 : 1)
    expect(run.stats.agent_replayed).toBe(1)
    expect(run.stats.reverts_written).toBe(kind === 'revert' ? 0 : 1)
  }
}, 120_000)

// Canvas.tla Fail. Every answer is checked against the disk (AckedKept), and the draw step
// checks the pen and the board agree on its stroke; a page shown an error fails the run.
test('a push whose commit fails is not acked; the page reconnects and the stroke lands once',
  async () => {
    const seed = seed_fixed ?? 7
    const steps = ['draw', 'restart', 'send'] as const
    const run = await simulate({ seed, steps })
    // The stroke is committed while it is drawn, not once the pen has rested.
    const commit = run.step_writes[0]!
    expect(commit).toBeLessThan(run.step_writes[1]!)
    expect(run.writes[commit]).toBe('board.snapshot')
    expect(run.drops).toBe(0)
    const failed = await simulate({ seed, steps, fail: commit })
    expect(failed.drops).toBe(1)
    expect(failed.writes.slice(0, commit + 1)).toEqual(run.writes.slice(0, commit + 1))
    expect(failed.receipts).toBe(1)
  }, 120_000)

test('the clock set back or jumped keeps every check', async () => {
  const seed = seed_fixed ?? 7
  const day_ms = 24 * 60 * 60 * 1000
  for (const jump_ms of [365 * day_ms, -day_ms]) {
    const time = new VirtualTime()
    const start = time.now_ms()
    let fired = 0
    time.timeout_set(() => { fired = time.now_ms() }, 50)
    time.wall_step(jump_ms)
    expect(time.now_ms()).toBe(start + jump_ms)
    expect(time.run_next_elapsed(time.elapsed_ms() + 49)).toBe(false)
    expect(time.run_next_elapsed(time.elapsed_ms() + 1)).toBe(true)
    expect(fired).toBe(start + jump_ms + 50)

    const steps = ['send', 'draw', { jump_ms }, 'edit', 'restart', 'resend', 'retry'] as const
    const run = await simulate({ seed, steps })
    expect(run.receipts).toBe(2)
    expect(run.stats.agent_replayed).toBe(1)
    expect(run.replies).toContain('push')
  }
}, 120_000)

// Pending page edits across drops, lost commit acknowledgements and Mac restarts.
// Drives the real TLSyncClient and Board on VirtualTime and SimulatedDisk, verifying
// Pending.tla's NoLostInk, Once and CurrentEpoch properties across every sync op kind.

type WireMsg = {
  type?: string
  action?: unknown
  diff?: Record<string, unknown[]>
  data?: WireMsg[]
  hydrationType?: string
  serverClock?: number
}

type OpKind =
  | 'put_geo'
  | 'put_draw'
  | 'patch_put'
  | 'patch_delete'
  | 'patch_append_path'
  | 'patch_append_segment'
  | 'remove'

type Expected = Map<string, TLShape | null>

const op_kinds: readonly OpKind[] = [
  'put_geo',
  'put_draw',
  'patch_put',
  'patch_delete',
  'patch_append_path',
  'patch_append_segment',
  'remove',
]

const pending_seeds = seed_fixed !== null
  ? [seed_fixed]
  : Array.from({ length: Number(process.env.PENDING_SEEDS ?? 25) }, (_, seed) => seed)

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function draw_points(points: ReadonlyArray<readonly [number, number]>) {
  return segments_free(points.map(([x, y]) => ({ x, y, z: 0.5 })))
}

function draw_record(
  id: string,
  x: number,
  points: ReadonlyArray<readonly [number, number]>,
  extra_segments: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [],
): TLDrawShape {
  const base = sketch_stroke(id, x, 10, points) as unknown as TLDrawShape
  if (extra_segments.length === 0) return base
  const more = extra_segments.flatMap((pts) => draw_points(pts))
  return { ...base, props: { ...base.props, segments: [...base.props.segments, ...more] } }
}

function geo_record(id: string, x: number, meta: Record<string, unknown> = {}): TLShape {
  return { ...(sketch_square(id, x) as unknown as TLShape), meta } as TLShape
}

function shape_from_board(board: Board, id: string): TLShape | undefined {
  return board.shapes().find((shape) => shape.id === id) as unknown as TLShape | undefined
}

function board_shapes_map(board: Board): Map<string, TLShape> {
  const map = new Map<string, TLShape>()
  for (const shape of board.shapes()) {
    assert(!map.has(shape.id), `shape ${shape.id} appears once on the board`)
    map.set(shape.id, shape as unknown as TLShape)
  }
  return map
}

function has_value_op(node: unknown, kind: string): boolean {
  if (Array.isArray(node)) {
    if (node[0] === kind) return true
    return node.some((item) => has_value_op(item, kind))
  }
  if (node !== null && typeof node === 'object') {
    return Object.values(node).some((value) => has_value_op(value, kind))
  }
  return false
}

class PendingWorld {
  readonly disk = new SimulatedDisk()
  readonly time = new VirtualTime()
  readonly prng: Prng
  board: Board
  readonly clients: SimulatedClient[] = []
  readonly sent_pushes: Array<{ client: string; diff: Record<string, unknown[]> }> = []
  readonly connects: Array<{ client: string; hydration: string; clock: number }> = []
  drop_push_for = new Set<string>()
  drop_ack_for = new Set<string>()
  pushes_dropped = 0
  acks_lost = 0
  restarts = 0
  private readonly restore: () => void
  private readonly auto_reconnect: boolean

  constructor(seed: number, auto_reconnect = false) {
    this.prng = new Prng(seed)
    this.auto_reconnect = auto_reconnect
    this.restore = globals_install(this.time, new Prng(seed + 0x4000_0000))
    Board.initialize_native(this.disk, '0000000000000001', '0000000000000002')
    this.board = Board.open({ time: this.time, disk: this.disk })
  }

  add_client(name: string, role: 'draw' | 'stage' = 'draw'): SimulatedClient {
    const client = new SimulatedClient(
      name,
      role,
      (sender, message) => this.to_server(sender, message as WireMsg),
      (requester) => this.client_restart(requester),
    )
    this.clients.push(client)
    return client
  }

  connect(client: SimulatedClient, guest?: GuestStamp): void {
    assert(client.connection === null, `${client.name} connects while offline`)
    const connection: Connection = {
      open: true,
      to_client_at_ms: 0,
      to_server_at_ms: 0,
      server_socket: {
        readyState: 1,
        send: (data) => this.to_client(client, connection, data),
        close: () => this.connection_drop(client, connection),
      },
    }
    client.connection = connection
    const accepted = this.board.session_open(
      client.session_id, client.role, connection.server_socket, guest,
    )
    assert(accepted, 'session accepted')
    client.socket.status_set('online')
  }

  disconnect(client: SimulatedClient): void {
    const connection = client.connection
    if (connection === null) return
    this.connection_drop(client, connection)
    this.board.session_close(client.session_id, connection.server_socket)
  }

  private connection_drop(client: SimulatedClient, connection: Connection): void {
    if (!connection.open) return
    connection.open = false
    connection.server_socket.readyState = 3
    this.drop_push_for.delete(client.name)
    this.drop_ack_for.delete(client.name)
    if (client.connection === connection) {
      client.connection = null
      client.socket.status_set('offline')
    }
  }

  private client_restart(client: SimulatedClient): void {
    if (client.connection !== null) this.disconnect(client)
    if (!this.auto_reconnect) return
    this.time.timeout_set(() => {
      if (client.connection === null) this.connect(client)
    }, this.prng.between(1, 20))
  }

  private to_server(client: SimulatedClient, message: WireMsg): void {
    const connection = client.connection
    if (connection === null) return
    if (message.type === 'push' && message.diff) {
      this.sent_pushes.push({ client: client.name, diff: clone(message.diff) })
      if (this.drop_push_for.delete(client.name)) {
        this.pushes_dropped += 1
        // Drop asynchronously on the wire so sendMessage returns before offline fires,
        // matching a real WebSocket whose send() never fires onclose re-entrantly.
        this.time.timeout_set(() => {
          if (client.connection === connection) this.disconnect(client)
        }, 1)
        return
      }
    }
    const text = JSON.stringify(message)
    const lag = this.time.elapsed_ms() + this.prng.between(1, 12)
    const at = Math.max(lag, connection.to_server_at_ms)
    connection.to_server_at_ms = at
    this.time.timeout_set(() => {
      if (!connection.open) return
      this.board.session_message(client.session_id, connection.server_socket, text)
    }, at - this.time.elapsed_ms())
  }

  private to_client(client: SimulatedClient, connection: Connection, text: string): void {
    if (!connection.open) return
    const lag = this.time.elapsed_ms() + this.prng.between(1, 12)
    const at = Math.max(lag, connection.to_client_at_ms)
    connection.to_client_at_ms = at
    this.time.timeout_set(() => {
      if (!connection.open) return
      const message = JSON.parse(text) as WireMsg
      if (push_committed(message) && this.drop_ack_for.delete(client.name)) {
        this.acks_lost += 1
        this.disconnect(client)
        return
      }
      if (message.type === 'connect') {
        this.connects.push({
          client: client.name,
          hydration: String(message.hydrationType ?? ''),
          clock: Number(message.serverClock ?? -1),
        })
      }
      client.socket.message_deliver(message)
    }, at - this.time.elapsed_ms())
  }

  async advance(duration_ms: number): Promise<void> {
    const until_ms = this.time.elapsed_ms() + duration_ms
    await microtasks_drain()
    while (this.time.run_next_elapsed(until_ms)) {
      await microtasks_drain()
    }
    await microtasks_drain()
  }

  // Wait for any debounced snapshot flush while sockets are offline, then reopen the board.
  // Once durable per-push commits land, the flush is already on disk and this wait is a no-op.
  async restart(flush_snapshot = true): Promise<number> {
    for (const client of this.clients) {
      if (client.connection !== null) this.disconnect(client)
    }
    if (flush_snapshot) await this.advance(save_delay_ms_max + 20)
    const before_clock = this.board.document_state().clock
    this.board.destroy()
    this.board = Board.open({ time: this.time, disk: this.disk })
    this.restarts += 1
    const after_clock = this.board.document_state().clock
    expect(after_clock).toBeGreaterThanOrEqual(before_clock + restart_clock_jump)
    return after_clock
  }

  assert_converged(): void {
    const state = this.board.document_state()
    for (const client of this.clients) {
      expect(client.loaded).toBe(true)
      expect(document_hash(client.records())).toBe(state.hash)
      const count = client.records().filter((r) => r.typeName === 'shape').length
      expect(count).toBe(state.shapes_count)
    }
  }

  close(): void {
    for (const client of this.clients) client.close()
    this.board.destroy()
    this.restore()
  }
}

type OpScenario = {
  readonly id: string
  readonly wire_op: string
  readonly seed_base?: TLShape
  readonly apply: (client: SimulatedClient) => TLShape | null
}

function scenario_for(kind: OpKind): OpScenario {
  const id = `shape:${kind}`
  if (kind === 'put_geo') {
    const record = geo_record(id, 40)
    return { id, wire_op: 'put', apply: (c) => (c.store.put([record]), record) }
  }
  if (kind === 'put_draw') {
    const record = draw_record(id, 20, [[0, 0], [10, 10]])
    return { id, wire_op: 'put', apply: (c) => (c.store.put([record]), record) }
  }
  if (kind === 'patch_put') {
    const base = geo_record(id, 10)
    const next = geo_record(id, 320)
    return { id, wire_op: 'put', seed_base: base, apply: (c) => (c.store.put([next]), next) }
  }
  if (kind === 'patch_delete') {
    const base = geo_record(id, 10, { tag: 'old', keep: true })
    const next = geo_record(id, 10, { keep: true })
    return { id, wire_op: 'delete', seed_base: base, apply: (c) => (c.store.put([next]), next) }
  }
  if (kind === 'patch_append_path') {
    const base = draw_record(id, 15, [[0, 0]])
    const next = draw_record(id, 15, [[0, 0], [20, 30]])
    return { id, wire_op: 'append', seed_base: base, apply: (c) => (c.store.put([next]), next) }
  }
  if (kind === 'patch_append_segment') {
    const base = draw_record(id, 15, [[0, 0], [10, 0]])
    const next = draw_record(id, 15, [[0, 0], [10, 0]], [[[30, 0], [40, 10]]])
    return { id, wire_op: 'append', seed_base: base, apply: (c) => (c.store.put([next]), next) }
  }
  const base = geo_record(id, 50)
  return {
    id, wire_op: 'remove', seed_base: base,
    apply: (c) => (c.store.remove([id as TLShape['id']]), null),
  }
}

for (const kind of op_kinds) {
  for (const mode of ['reconnect', 'restart'] as const) {
    test(`lost ack + ${mode} applies ${kind} once`, async () => {
      const world = new PendingWorld(100)
      try {
        const pen = world.add_client('pen', 'draw')
        const stage = world.add_client('stage', 'stage')
        world.connect(pen)
        world.connect(stage)
        await world.advance(200)

        const scenario = scenario_for(kind)
        if (scenario.seed_base) {
          pen.store.put([scenario.seed_base])
          await world.advance(300)
          expect(shape_from_board(world.board, scenario.id)).toEqual(scenario.seed_base)
        }

        const pushes_before = world.sent_pushes.length
        world.drop_ack_for.add(pen.name)
        const expected = scenario.apply(pen)
        await world.advance(300)

        expect(world.acks_lost).toBe(1)
        expect(pen.connection).toBeNull()
        const push = world.sent_pushes.slice(pushes_before).find((p) => scenario.id in p.diff)
        expect(push).toBeDefined()
        expect(has_value_op(push!.diff[scenario.id], scenario.wire_op)).toBe(true)
        // The edit already committed on the Mac before its ack was dropped.
        expect(shape_from_board(world.board, scenario.id) ?? null).toEqual(expected)

        const pushes_after_commit = world.sent_pushes.length
        if (mode === 'restart') await world.restart(true)
        world.connect(pen)
        if (stage.connection === null) world.connect(stage)
        await world.advance(300)

        const last_connect = world.connects.filter((c) => c.client === pen.name).at(-1)!
        expect(last_connect.hydration).toBe(mode === 'restart' ? 'wipe_all' : 'wipe_presence')
        // Idempotent rebase sends no duplicate push for an already-committed record.
        const extra = world.sent_pushes
          .slice(pushes_after_commit)
          .filter((p) => scenario.id in p.diff)
        expect(extra).toHaveLength(0)
        expect(shape_from_board(world.board, scenario.id) ?? null).toEqual(expected)
        expect(pen.store.get(scenario.id as TLShape['id']) ?? null).toEqual(expected)
        world.assert_converged()
      } finally {
        world.close()
      }
    })
  }
}

for (const kind of op_kinds) {
  for (const mode of ['reconnect', 'restart'] as const) {
    test(`dropped push before commit + ${mode} delivers ${kind} once`, async () => {
      const world = new PendingWorld(200)
      try {
        const pen = world.add_client('pen', 'draw')
        world.connect(pen)
        await world.advance(200)

        const scenario = scenario_for(kind)
        if (scenario.seed_base) {
          pen.store.put([scenario.seed_base])
          await world.advance(300)
        }

        world.drop_push_for.add(pen.name)
        const expected = scenario.apply(pen)
        await world.advance(300)

        expect(world.pushes_dropped).toBe(1)
        expect(pen.connection).toBeNull()
        // Never committed yet on the Mac, still held under its record id on the page.
        const before = shape_from_board(world.board, scenario.id) ?? null
        expect(before).toEqual(scenario.seed_base ?? null)
        expect(pen.store.get(scenario.id as TLShape['id']) ?? null).toEqual(expected)

        if (mode === 'restart') await world.restart(true)
        world.connect(pen)
        await world.advance(300)

        const last_connect = world.connects.filter((c) => c.client === pen.name).at(-1)!
        expect(last_connect.hydration).toBe(mode === 'restart' ? 'wipe_all' : 'wipe_presence')
        expect(shape_from_board(world.board, scenario.id) ?? null).toEqual(expected)
        expect(pen.store.get(scenario.id as TLShape['id']) ?? null).toEqual(expected)
        world.assert_converged()
      } finally {
        world.close()
      }
    })
  }
}

test('offline edits including multi-append strokes survive a Mac restart', async () => {
  const world = new PendingWorld(300)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(200)

    const existing_draw = draw_record('shape:grow', 10, [[0, 0]])
    const existing_move = geo_record('shape:move', 10)
    const existing_del = geo_record('shape:del', 90)
    pen.store.put([existing_draw, existing_move, existing_del])
    await world.advance(300)

    world.disconnect(pen)
    const grown_once = draw_record('shape:grow', 10, [[0, 0], [10, 10]])
    const grown_twice = draw_record('shape:grow', 10, [[0, 0], [10, 10], [25, 40]])
    const created = draw_record('shape:fresh', 50, [[0, 0], [5, 15]])
    const moved = geo_record('shape:move', 450)
    pen.store.put([grown_once])
    await world.advance(50)
    pen.store.put([grown_twice, created, moved])
    pen.store.remove(['shape:del' as TLShape['id']])
    await world.advance(100)

    await world.restart(true)
    world.connect(pen)
    world.connect(stage)
    await world.advance(400)

    expect(shape_from_board(world.board, 'shape:grow')).toEqual(grown_twice)
    expect(shape_from_board(world.board, 'shape:fresh')).toEqual(created)
    expect(shape_from_board(world.board, 'shape:move')).toEqual(moved)
    expect(shape_from_board(world.board, 'shape:del')).toBeUndefined()
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('mixed lost-ack and offline edits rebase together across a Mac restart', async () => {
  const world = new PendingWorld(400)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(200)

    const stroke_a = draw_record('shape:a', 10, [[0, 0]])
    const box_c = geo_record('shape:c', 10)
    pen.store.put([stroke_a, box_c])
    await world.advance(300)

    // Record A commits on the Mac, but its ack is lost and the socket cuts.
    world.drop_ack_for.add(pen.name)
    const stroke_a_ext = draw_record('shape:a', 10, [[0, 0], [30, 20]])
    pen.store.put([stroke_a_ext])
    await world.advance(300)
    expect(world.acks_lost).toBe(1)
    expect(pen.connection).toBeNull()

    // While offline, record B is created and record C is moved.
    const stroke_b = draw_record('shape:b', 80, [[0, 0], [15, 25]])
    const box_c_moved = geo_record('shape:c', 600)
    pen.store.put([stroke_b, box_c_moved])
    await world.advance(100)

    await world.restart(true)
    world.connect(pen)
    world.connect(stage)
    await world.advance(400)

    expect(shape_from_board(world.board, 'shape:a')).toEqual(stroke_a_ext)
    expect(shape_from_board(world.board, 'shape:b')).toEqual(stroke_b)
    expect(shape_from_board(world.board, 'shape:c')).toEqual(box_c_moved)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('two pens on distinct records converge across lost ack and Mac restart', async () => {
  const world = new PendingWorld(500)
  try {
    const pen1 = world.add_client('pen1', 'draw')
    const pen2 = world.add_client('pen2', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen1)
    world.connect(pen2)
    world.connect(stage)
    await world.advance(200)

    const a0 = draw_record('shape:a', 10, [[0, 0]])
    pen1.store.put([a0])
    await world.advance(300)

    world.drop_ack_for.add(pen1.name)
    const a1 = draw_record('shape:a', 10, [[0, 0], [12, 18]])
    pen1.store.put([a1])
    await world.advance(250)
    expect(world.acks_lost).toBe(1)

    const b0 = draw_record('shape:b', 100, [[0, 0], [40, 50]])
    pen2.store.put([b0])
    await world.advance(250)

    await world.restart(true)
    world.connect(pen1)
    world.connect(pen2)
    world.connect(stage)
    await world.advance(400)

    expect(shape_from_board(world.board, 'shape:a')).toEqual(a1)
    expect(shape_from_board(world.board, 'shape:b')).toEqual(b0)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('consecutive Mac restarts while edits wait offline preserve every edit once', async () => {
  const world = new PendingWorld(600)
  try {
    const pen = world.add_client('pen', 'draw')
    world.connect(pen)
    await world.advance(200)
    const clock0 = world.board.document_state().clock

    world.disconnect(pen)
    const a = draw_record('shape:a', 10, [[0, 0], [10, 20]])
    pen.store.put([a])
    await world.advance(80)

    await world.restart(true)
    const b = geo_record('shape:b', 220)
    pen.store.put([b])
    await world.advance(80)

    const clock2 = await world.restart(true)
    expect(clock2).toBeGreaterThanOrEqual(clock0 + 2 * restart_clock_jump)

    world.connect(pen)
    await world.advance(400)

    const last = world.connects.at(-1)!
    expect(last.hydration).toBe('wipe_all')
    expect(last.clock).toBeGreaterThanOrEqual(clock2)
    expect(shape_from_board(world.board, 'shape:a')).toEqual(a)
    expect(shape_from_board(world.board, 'shape:b')).toEqual(b)
    world.assert_converged()
  } finally {
    world.close()
  }
})

type SeedStats = {
  puts: number
  patches: number
  appends: number
  removes: number
  acks_lost: number
  pushes_dropped: number
  restarts: number
  wipe_all: number
  wipe_presence: number
}

type SeedState = {
  readonly world: PendingWorld
  readonly pen: SimulatedClient
  readonly expected: Expected
  readonly in_flight: Set<string>
  readonly point_counts: Map<string, number>
  readonly stats: SeedStats
  next_id: number
  epoch_clock: number
  needs_wipe: boolean
}

function check_pending_invariants(state: SeedState): void {
  const mac = board_shapes_map(state.world.board)
  for (const [id, want] of state.expected) {
    const on_mac = mac.get(id) ?? null
    const on_page = state.pen.store.get(id as TLShape['id']) ?? null
    const same = (a: TLShape | null, b: TLShape | null) =>
      JSON.stringify(a) === JSON.stringify(b)
    assert(same(on_mac, want) || same(on_page, want), `NoLostInk violated for ${id}`)
    if (on_mac && want && on_mac.type === 'draw' && want.type === 'draw') {
      const m = (on_mac as TLDrawShape).props.segments
      const w = (want as TLDrawShape).props.segments
      assert(m.length <= w.length, `Once violated (segments doubled) for ${id}`)
      assert(m[0]!.path.length <= w[0]!.path.length, `Once violated (path doubled) for ${id}`)
    }
  }
  if (state.pen.connection !== null && !state.needs_wipe) {
    const last = state.world.connects.filter((c) => c.client === state.pen.name).at(-1)
    assert(last !== undefined && last.clock >= state.epoch_clock, 'CurrentEpoch violated')
  }
}

function arm_wire_fault(state: SeedState, ack_chance: number): void {
  if (state.pen.connection === null) return
  if (state.world.prng.chance(ack_chance)) state.world.drop_ack_for.add(state.pen.name)
  else if (state.world.prng.chance(0.2)) state.world.drop_push_for.add(state.pen.name)
}

function seed_create_shape(state: SeedState): void {
  const id = `shape:p${++state.next_id}`
  const is_draw = state.world.prng.chance(0.55)
  const rec = is_draw
    ? draw_record(id, state.world.prng.below(500), [[0, 0]])
    : geo_record(id, state.world.prng.below(500), { tag: 'v0', keep: true })
  if (is_draw) state.point_counts.set(id, 1)
  arm_wire_fault(state, 0.35)
  state.pen.store.put([rec])
  state.expected.set(id, rec)
  state.in_flight.add(id)
  state.stats.puts += 1
}

function seed_mutate_shape(state: SeedState, id: string): void {
  const prev = state.expected.get(id)!
  arm_wire_fault(state, 0.4)
  if (prev.typeName === 'shape' && prev.type === 'draw') {
    const prev_draw = prev as TLDrawShape
    const grow_path = state.world.prng.chance(0.75)
    let segments = prev_draw.props.segments
    if (grow_path) {
      const count = (state.point_counts.get(id) ?? 1) + 1
      state.point_counts.set(id, count)
      const pts = Array.from({ length: count }, (_, i) => [i * 10, i * 5] as const)
      segments = [draw_points(pts)[0]!, ...prev_draw.props.segments.slice(1)]
    } else {
      const seg_idx = prev_draw.props.segments.length
      segments = [...segments, ...draw_points([[seg_idx * 12, 0], [seg_idx * 12 + 8, 8]])]
    }
    const next: TLDrawShape = { ...prev_draw, props: { ...prev_draw.props, segments } }
    state.pen.store.put([next])
    state.expected.set(id, next)
    state.stats.appends += 1
  } else if (state.world.prng.chance(0.3)) {
    state.pen.store.remove([id as TLShape['id']])
    state.expected.set(id, null)
    state.stats.removes += 1
  } else {
    const next = geo_record(id, state.world.prng.below(2000), { keep: true })
    state.pen.store.put([next])
    state.expected.set(id, next)
    state.stats.patches += 1
  }
  state.in_flight.add(id)
}

async function seed_connect_pen(state: SeedState): Promise<void> {
  const before = state.world.connects.length
  state.world.connect(state.pen)
  await state.world.advance(180)
  const joined = state.world.connects.slice(before).find((c) => c.client === state.pen.name)
  if (joined && state.needs_wipe) {
    expect(joined.hydration).toBe('wipe_all')
    state.needs_wipe = false
  }
}

async function seed_step(state: SeedState): Promise<void> {
  const roll = state.world.prng.below(100)
  const settled = [...state.expected.entries()]
    .filter(([id, rec]) => rec !== null && !state.in_flight.has(id))
    .map(([id]) => id)

  if (roll < 22) {
    seed_create_shape(state)
  } else if (roll < 56) {
    if (settled.length > 0) {
      seed_mutate_shape(state, settled[state.world.prng.below(settled.length)]!)
    } else {
      seed_create_shape(state)
    }
  } else if (roll < 74) {
    if (state.pen.connection !== null) state.world.disconnect(state.pen)
    else await seed_connect_pen(state)
  } else if (roll < 86) {
    state.epoch_clock = await state.world.restart(true)
    state.needs_wipe = true
  } else if (state.pen.connection === null) {
    await seed_connect_pen(state)
  }

  await state.world.advance(200)
  if (state.pen.connection !== null && !state.world.drop_ack_for.has(state.pen.name)
    && !state.world.drop_push_for.has(state.pen.name)) {
    const mac = board_shapes_map(state.world.board)
    for (const id of [...state.in_flight]) {
      const want = state.expected.get(id) ?? null
      if (JSON.stringify(mac.get(id) ?? null) === JSON.stringify(want)) state.in_flight.delete(id)
    }
  }
  check_pending_invariants(state)
}

async function run_pending_seed(seed: number, steps: number): Promise<SeedStats> {
  const world = new PendingWorld(seed)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(150)

    const state: SeedState = {
      world, pen, expected: new Map(), in_flight: new Set(), point_counts: new Map(),
      stats: {
        puts: 0, patches: 0, appends: 0, removes: 0,
        acks_lost: 0, pushes_dropped: 0, restarts: 0, wipe_all: 0, wipe_presence: 0,
      },
      next_id: 0, epoch_clock: world.board.document_state().clock, needs_wipe: false,
    }
    for (let step = 0; step < steps; step += 1) await seed_step(state)

    if (pen.connection === null) world.connect(pen)
    if (stage.connection === null) world.connect(stage)
    await world.advance(600)

    const mac = board_shapes_map(world.board)
    for (const [id, want] of state.expected) expect(mac.get(id) ?? null).toEqual(want)
    world.assert_converged()
    const pen_connects = world.connects.filter((c) => c.client === pen.name)
    state.stats.acks_lost = world.acks_lost
    state.stats.pushes_dropped = world.pushes_dropped
    state.stats.restarts = world.restarts
    state.stats.wipe_all = pen_connects.filter((c) => c.hydration === 'wipe_all').length
    state.stats.wipe_presence = pen_connects.filter((c) => c.hydration === 'wipe_presence').length
    return state.stats
  } finally {
    world.close()
  }
}

test('seeded simulations with lost acks and restarts hold Pending invariants', async () => {
  const total: SeedStats = {
    puts: 0, patches: 0, appends: 0, removes: 0,
    acks_lost: 0, pushes_dropped: 0, restarts: 0, wipe_all: 0, wipe_presence: 0,
  }
  for (const seed of pending_seeds) {
    try {
      const stats = await run_pending_seed(seed, 60)
      for (const key of Object.keys(total) as Array<keyof SeedStats>) total[key] += stats[key]
    } catch (error) {
      throw new Error(`pending seed ${seed}: ${(error as Error).message}`, { cause: error })
    }
  }
  console.log('pending simulation totals', total)
  if (seed_fixed === null) {
    for (const key of Object.keys(total) as Array<keyof SeedStats>) {
      expect(total[key], `${key} happened at least once`).toBeGreaterThan(0)
    }
  }
}, 60_000)

test('full simulator converges when a push ack is lost before a Mac restart', async () => {
  const steps = ['draw', 'send', 'edit', 'restart', 'resend', 'retry', 'undo'] as const
  const baseline = await simulate({ seed: 7, steps })
  const lose_reply = baseline.replies.indexOf('push')
  expect(lose_reply).toBeGreaterThanOrEqual(0)
  const run = await simulate({ seed: 7, steps, lose_reply })
  expect(run.lost).toBe('push')
  expect(run.stats.restarts).toBeGreaterThanOrEqual(1)
  expect(run.stats.edits).toBeGreaterThanOrEqual(1)
}, 120_000)

// Reported gaps in pending-edit survival across a lost commit acknowledgement.

// Gap (a): append then append across a lost ack loses the offline continuation.
test('lost ack + offline append keeps the second half of a draw stroke', async () => {
  const world = new PendingWorld(701)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(200)

    const path_0 = draw_record('shape:gap_a_path', 15, [[0, 0]])
    const seg_0 = draw_record('shape:gap_a_seg', 15, [[0, 0], [10, 0]])
    pen.store.put([path_0, seg_0])
    await world.advance(300)

    const pushes_before = world.sent_pushes.length
    world.drop_ack_for.add(pen.name)
    const path_1 = draw_record('shape:gap_a_path', 15, [[0, 0], [10, 10]])
    const seg_1 = draw_record('shape:gap_a_seg', 15, [[0, 0], [10, 0]], [[[30, 0], [40, 10]]])
    pen.store.put([path_1, seg_1])
    await world.advance(300)

    expect(world.acks_lost).toBe(1)
    expect(pen.connection).toBeNull()
    const push = world.sent_pushes.slice(pushes_before).find((p) => 'shape:gap_a_path' in p.diff)
    expect(push).toBeDefined()
    expect(has_value_op(push!.diff['shape:gap_a_path'], 'append')).toBe(true)
    expect(has_value_op(push!.diff['shape:gap_a_seg'], 'append')).toBe(true)
    expect(shape_from_board(world.board, 'shape:gap_a_path')).toEqual(path_1)
    expect(shape_from_board(world.board, 'shape:gap_a_seg')).toEqual(seg_1)

    const path_2 = draw_record('shape:gap_a_path', 15, [[0, 0], [10, 10], [25, 40]])
    const seg_2 = draw_record(
      'shape:gap_a_seg', 15, [[0, 0], [10, 0]], [[[30, 0], [40, 10]], [[60, 0], [70, 10]]],
    )
    pen.store.put([path_2, seg_2])
    await world.advance(100)

    world.connect(pen)
    await world.advance(300)

    expect({
      path: shape_from_board(world.board, 'shape:gap_a_path'),
      seg: shape_from_board(world.board, 'shape:gap_a_seg'),
    }).toEqual({ path: path_2, seg: seg_2 })
    world.assert_converged()
  } finally {
    world.close()
  }
})

// Gap (b), create then delete: cancelling a create across a lost ack leaves it on the board.
test('lost ack on create + offline delete removes the shape from the board', async () => {
  const world = new PendingWorld(702)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(200)

    const id = 'shape:gap_b1' as TLShape['id']
    const created = geo_record(id, 40)
    world.drop_ack_for.add(pen.name)
    pen.store.put([created])
    await world.advance(300)

    expect(world.acks_lost).toBe(1)
    expect(pen.connection).toBeNull()
    expect(shape_from_board(world.board, id)).toEqual(created)

    pen.store.remove([id])
    await world.advance(100)
    expect(pen.store.get(id)).toBeUndefined()

    world.connect(pen)
    await world.advance(300)

    expect(shape_from_board(world.board, id)).toBeUndefined()
    expect(pen.store.get(id)).toBeUndefined()
    world.assert_converged()
  } finally {
    world.close()
  }
})

// Gap (b), delete then recreate/Undo: restoring a deleted shape across a lost ack loses it.
test('lost ack on delete + offline recreate restores the shape on the board', async () => {
  const world = new PendingWorld(703)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(200)

    const id = 'shape:gap_b2' as TLShape['id']
    const base = geo_record(id, 50)
    pen.store.put([base])
    await world.advance(300)
    expect(shape_from_board(world.board, id)).toEqual(base)

    world.drop_ack_for.add(pen.name)
    pen.store.remove([id])
    await world.advance(300)

    expect(world.acks_lost).toBe(1)
    expect(pen.connection).toBeNull()
    expect(shape_from_board(world.board, id)).toBeUndefined()

    // Undo restores the deleted record into the store before reconnect.
    pen.store.put([base])
    await world.advance(100)
    expect(pen.store.get(id)).toEqual(base)

    world.connect(pen)
    await world.advance(300)

    expect(shape_from_board(world.board, id)).toEqual(base)
    expect(pen.store.get(id)).toEqual(base)
    world.assert_converged()
  } finally {
    world.close()
  }
})

// Gap (b), update A to B then B to A/Undo: reverting an update across a lost ack ends at B.
test('lost ack on update A to B + offline revert B to A ends at A', async () => {
  const world = new PendingWorld(704)
  try {
    const pen = world.add_client('pen', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen)
    world.connect(stage)
    await world.advance(200)

    const id = 'shape:gap_b3' as TLShape['id']
    const shape_a = geo_record(id, 10)
    const shape_b = geo_record(id, 320)
    pen.store.put([shape_a])
    await world.advance(300)
    expect(shape_from_board(world.board, id)).toEqual(shape_a)

    world.drop_ack_for.add(pen.name)
    pen.store.put([shape_b])
    await world.advance(300)

    expect(world.acks_lost).toBe(1)
    expect(pen.connection).toBeNull()
    expect(shape_from_board(world.board, id)).toEqual(shape_b)

    // Undo or a move back restores A before reconnect.
    pen.store.put([shape_a])
    await world.advance(100)
    expect(pen.store.get(id)).toEqual(shape_a)

    world.connect(pen)
    await world.advance(300)

    expect(shape_from_board(world.board, id)).toEqual(shape_a)
    expect(pen.store.get(id)).toEqual(shape_a)
    world.assert_converged()
  } finally {
    world.close()
  }
})

// Gap (c): reconnecting after a lost ack overwrites a newer edit and restores a newer delete.
test('lost ack does not overwrite a newer edit or restore a newer delete', async () => {
  const world = new PendingWorld(705)
  try {
    const pen1 = world.add_client('pen1', 'draw')
    const pen2 = world.add_client('pen2', 'draw')
    const stage = world.add_client('stage', 'stage')
    world.connect(pen1)
    world.connect(pen2)
    world.connect(stage)
    await world.advance(200)

    const edit_id = 'shape:gap_c_edit' as TLShape['id']
    const del_id = 'shape:gap_c_del' as TLShape['id']
    const edit_a = geo_record(edit_id, 10)
    pen1.store.put([edit_a])
    await world.advance(300)

    const edit_b = geo_record(edit_id, 200)
    const created = geo_record(del_id, 80)
    world.drop_ack_for.add(pen1.name)
    pen1.store.put([edit_b, created])
    await world.advance(300)

    expect(world.acks_lost).toBe(1)
    expect(pen1.connection).toBeNull()
    expect(shape_from_board(world.board, edit_id)).toEqual(edit_b)
    expect(shape_from_board(world.board, del_id)).toEqual(created)
    expect(pen2.store.get(edit_id)).toEqual(edit_b)
    expect(pen2.store.get(del_id)).toEqual(created)

    const edit_c = geo_record(edit_id, 500)
    pen2.store.put([edit_c])
    pen2.store.remove([del_id])
    await world.advance(300)
    expect(shape_from_board(world.board, edit_id)).toEqual(edit_c)
    expect(shape_from_board(world.board, del_id)).toBeUndefined()

    world.connect(pen1)
    await world.advance(300)

    expect({
      edit: shape_from_board(world.board, edit_id) ?? null,
      del: shape_from_board(world.board, del_id) ?? null,
    }).toEqual({ edit: edit_c, del: null })
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('a new page replays offline ink when a 1.13.0 Mac sends no receipt', async () => {
  const world = new PendingWorld(706)
  try {
    const pen = world.add_client('pen')
    const deliver = pen.socket.message_deliver.bind(pen.socket)
    Reflect.deleteProperty(world.board['room'].storage, 'getPushStream')
    let omitted = 0
    pen.socket.message_deliver = message => {
      if ('type' in message && message.type === 'connect') {
        expect(message).not.toHaveProperty('nextClientClock')
        expect(message).not.toHaveProperty('lastCommittedClientClock')
        if (world.acks_lost) omitted++
      }
      deliver(message)
    }
    world.connect(pen)
    await world.advance(200)
    const shape = geo_record('shape:legacy', 1)
    world.drop_ack_for.add(pen.name)
    pen.store.put([shape])
    await world.advance(200)
    expect(world.acks_lost).toBe(1)
    const moved = { ...shape, x: 2 }
    pen.store.put([moved])
    world.connect(pen)
    await world.advance(200)
    expect(omitted).toBe(1)
    expect(shape_from_board(world.board, shape.id)).toEqual(moved)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('a refused canvas transaction leaves the page push eligible for retry', async () => {
  const world = new PendingWorld(707)
  try {
    const pen = world.add_client('pen')
    world.connect(pen)
    await world.advance(200)
    const shape = geo_record('shape:retry', 1)
    world.disk.write_fault_armed = true
    pen.store.put([shape])
    await world.advance(200)
    expect(pen.connection).toBeNull()
    expect(shape_from_board(world.board, shape.id)).toBeUndefined()
    await world.restart(false)
    world.connect(pen)
    await world.advance(200)
    expect(shape_from_board(world.board, shape.id)).toEqual(shape)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('restart retires only the committed prefix and keeps the net edits after it', async () => {
  const world = new PendingWorld(708)
  try {
    const pen = world.add_client('pen')
    const peer = world.add_client('peer')
    world.connect(pen)
    world.connect(peer)
    await world.advance(200)
    const original = geo_record('shape:peer', 1)
    pen.store.put([original])
    await world.advance(200)

    // Two pushes reach the room, neither answer returns, then a third push is lost.
    pen.connection!.server_socket.send = () => {}
    const first = geo_record('shape:first', 10)
    const second = geo_record('shape:second', 20)
    const last = geo_record('shape:last', 30)
    pen.store.put([first])
    await world.advance(100)
    pen.store.put([second])
    await world.advance(100)
    world.drop_push_for.add(pen.name)
    pen.store.put([last, { ...original, x: 2 }])
    await world.advance(100)
    expect(world.pushes_dropped).toBe(1)
    expect(shape_from_board(world.board, first.id)).toEqual(first)
    expect(shape_from_board(world.board, second.id)).toEqual(second)
    expect(shape_from_board(world.board, last.id)).toBeUndefined()

    // The local move is undone before delivery. Only the peer moved this shape.
    pen.store.put([original])
    pen.store.remove([second.id])
    peer.store.remove([first.id])
    const moved = { ...original, x: 3 }
    peer.store.put([moved])
    await world.advance(100)
    await world.restart(false)
    world.connect(pen)
    world.disconnect(pen) // a failed handshake must keep the queue too
    world.connect(pen)
    world.connect(peer)
    await world.advance(300)
    expect(shape_from_board(world.board, first.id)).toBeUndefined()
    expect(shape_from_board(world.board, second.id)).toBeUndefined()
    expect(shape_from_board(world.board, last.id)).toEqual(last)
    expect(shape_from_board(world.board, moved.id)).toEqual(moved)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('a failed live rebase cannot turn a receipt into an undo', async () => {
  const world = new PendingWorld(709)
  try {
    const pen = world.add_client('pen')
    world.connect(pen)
    await world.advance(200)
    const serverClock = world.board.document_state().clock
    const saved = geo_record('shape:saved', 1)
    pen.connection!.server_socket.send = () => {}
    pen.store.put([saved])
    await world.advance(100)
    expect(shape_from_board(world.board, saved.id)).toEqual(saved)

    // Fail while rebuilding speculativeChanges over an earlier incoming frame.
    const extract = pen.store.extractingChanges
    pen.store.extractingChanges = () => {
      pen.store.extractingChanges = extract
      throw new Error('injected live rebase failure')
    }
    pen.socket.message_deliver({ type: 'patch', diff: {}, serverClock })
    await world.advance(100)
    expect(pen.connection).toBeNull()
    world.connect(pen)
    await world.advance(200)
    expect(shape_from_board(world.board, saved.id)).toEqual(saved)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('a fresh clock stream in the same tab cannot inherit the last page receipt', async () => {
  const world = new PendingWorld(710)
  try {
    const first = world.add_client('tab')
    world.connect(first)
    await world.advance(200)
    const saved = geo_record('shape:old', 1)
    first.store.put([saved])
    await world.advance(200)
    world.disconnect(first)
    const next = world.add_client('tab')
    world.connect(next)
    await world.advance(200)
    const fresh = geo_record('shape:fresh', 2)
    world.drop_push_for.add(next.name)
    next.store.put([fresh])
    await world.advance(200)
    expect(world.pushes_dropped).toBe(1)
    world.connect(next)
    await world.advance(200)
    expect(shape_from_board(world.board, saved.id)).toEqual(saved)
    expect(shape_from_board(world.board, fresh.id)).toEqual(fresh)
    expect(document_hash(next.records())).toBe(world.board.document_state().hash)
  } finally {
    world.close()
  }
})

for (const cut of ['partial', 'discard', 'rebase']) {
  test('lost answers across a ' + cut + ' preserve only the outstanding edits', async () => {
    const world = new PendingWorld(711)
    try {
      const pen = world.add_client('pen')
      const peer = world.add_client('peer')
      world.connect(pen)
      world.connect(peer)
      await world.advance(200)
      const x = geo_record('shape:x', 0)
      const y = geo_record('shape:y', 0)
      pen.store.put([x, y])
      await world.advance(200)

      // Hide the peer's changes and both push results. The room can take only part
      // of the first push, or none of it. A later exact push gets through too.
      const actions: unknown[] = []
      pen.connection!.server_socket.send = (text) => {
        for (const msg of JSON.parse(text).data ?? []) {
          if (msg.type === 'push_result') actions.push(msg.action)
        }
      }
      if (cut === 'rebase') peer.store.put([{ ...x, x: 1 }])
      else peer.store.remove([x.id])
      await world.advance(100)
      const move = { ...x, x: 1, y: cut === 'rebase' ? 1 : 0 }
      pen.store.put(cut === 'partial' ? [move, { ...y, x: 1 }] : [move])
      await world.advance(100)
      const z = geo_record('shape:z', 1)
      pen.store.put([z])
      await world.advance(100)
      expect(actions).toHaveLength(2)
      if (cut === 'discard') expect(actions[0]).toBe('discard')
      else expect(actions[0]).toHaveProperty('rebaseWithDiff')
      expect(actions[1]).toBe('commit')
      world.disconnect(pen)

      // A discarded move was cancelled. A cut move still needs x, but the
      // committed part (y on rebase) must never be replayed over a newer edit.
      if (cut === 'discard') pen.store.put([x])
      pen.store.remove([z.id])
      const later = { ...x, x: cut === 'discard' ? 2 : 0, y: 3 }
      peer.store.put([later, { ...y, x: 4 }])
      await world.advance(100)
      await world.restart(false)
      world.connect(pen)
      world.connect(peer)
      await world.advance(300)
      expect(shape_from_board(world.board, x.id)).toEqual({
        ...later, x: cut === 'discard' ? 2 : 1,
      })
      expect(shape_from_board(world.board, y.id)).toEqual({ ...y, x: 4 })
      expect(shape_from_board(world.board, z.id)).toBeUndefined()
      world.assert_converged()
    } finally {
      world.close()
    }
  })
}

test('a lost first frame cuts the socket before its successor can commit', async () => {
  const world = new PendingWorld(712)
  try {
    const pen = world.add_client('pen')
    world.connect(pen)
    await world.advance(200)
    const x = geo_record('shape:x', 1)
    const y = geo_record('shape:y', 2)
    const connection = pen.connection!
    connection.to_server_at_ms = world.time.elapsed_ms() + 300
    connection.server_socket.send = () => {}
    pen.store.put([x])
    await world.advance(100)
    pen.store.put([y])
    await world.advance(100)
    expect(world.sent_pushes.slice(-2).map(p => Object.keys(p.diff))).toEqual([[x.id], [y.id]])
    world.disconnect(pen)
    await world.advance(300)
    expect(shape_from_board(world.board, x.id)).toBeUndefined()
    expect(shape_from_board(world.board, y.id)).toBeUndefined()
    world.connect(pen)
    await world.advance(300)
    expect(Object.keys(world.sent_pushes.at(-1)!.diff)).toEqual([x.id, y.id])
    expect(shape_from_board(world.board, x.id)).toEqual(x)
    expect(shape_from_board(world.board, y.id)).toEqual(y)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('after 256 newer streams a lost answer uses the same replay as a 1.13.0 room', async () => {
  const world = new PendingWorld(713)
  try {
    const pen = world.add_client('pen')
    world.connect(pen)
    await world.advance(200)
    const shape = geo_record('shape:expired', 1)
    world.drop_ack_for.add(pen.name)
    pen.store.put([shape])
    await world.advance(100)
    expect(world.acks_lost).toBe(1)
    pen.store.remove([shape.id])
    const fresh = geo_record('shape:fresh', 10)
    pen.store.put([fresh])
    const socket = { readyState: 1, send() {}, close() {} }
    const schema = pen.store.schema.serialize()
    for (let i = 0; i < 256; i++) {
      const storeId = String(i).padStart(21, '0')
      expect(world.board.session_open('other', 'draw', socket)).toBe(true)
      world.board.session_message('other', socket, JSON.stringify({
        type: 'connect', connectRequestId: 'other', protocolVersion: 8, schema, storeId,
        lastServerClock: world.board.document_state().clock,
      }))
      world.board.session_message('other', socket, JSON.stringify({
        type: 'push', clientClock: 0, storeId,
        diff: { 'shape:other': ['put', geo_record('shape:other', i)] },
      }))
      world.board.session_close('other', socket)
    }
    world.connect(pen)
    await world.advance(200)
    // The local create/delete squashed to nothing. Legacy replay retains the
    // remote create and sends only the independent offline edit.
    expect(Object.keys(world.sent_pushes.at(-1)!.diff)).toEqual([fresh.id])
    expect(shape_from_board(world.board, shape.id)).toEqual(shape)
    expect(shape_from_board(world.board, fresh.id)).toEqual(fresh)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('an offline undo replays over another writer after a lost reply', async () => {
  const world = new PendingWorld(714)
  try {
    const pen = world.add_client('pen')
    const peer = world.add_client('peer')
    world.connect(pen)
    world.connect(peer)
    await world.advance(200)
    const x = geo_record('shape:move', 0)
    const y = geo_record('shape:create', 0)
    pen.store.put([x])
    await world.advance(100)
    world.drop_ack_for.add(pen.name)
    pen.store.put([{ ...x, x: 1, y: 1 }, y])
    await world.advance(100)
    expect(world.acks_lost).toBe(1)
    pen.store.put([x])
    pen.store.remove([y.id])
    peer.store.put([{ ...x, x: 2, y: 1 }, { ...y, x: 3 }])
    await world.advance(100)
    world.connect(pen)
    await world.advance(200)
    expect(shape_from_board(world.board, x.id)).toEqual(x)
    expect(shape_from_board(world.board, y.id)).toBeUndefined()
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('before the first push offline edits replay over later peer fields', async () => {
  const world = new PendingWorld(715)
  try {
    const peer = world.add_client('peer')
    const pen = world.add_client('pen')
    world.connect(peer)
    await world.advance(100)
    const shape = geo_record('shape:shared', 10)
    peer.store.put([shape])
    await world.advance(100)
    world.connect(pen)
    await world.advance(100)
    expect(pen.store.get(shape.id)).toEqual(shape)
    world.disconnect(pen)
    pen.store.put([{ ...shape, x: 20, y: 1 }])
    peer.store.put([{ ...shape, x: 30 }])
    await world.advance(100)
    expect(world.sent_pushes.every(push => push.client === peer.name)).toBe(true)
    world.connect(pen)
    await world.advance(200)
    expect(shape_from_board(world.board, shape.id)).toEqual({ ...shape, x: 20, y: 1 })
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('offline move and delete replay after a stamped guest create', async () => {
  const world = new PendingWorld(716)
  try {
    const guest = { id: '0000000000000003', name: 'visitor' }
    const pen = world.add_client('pen')
    const peer = world.add_client('peer')
    world.connect(pen, guest)
    world.connect(peer)
    await world.advance(100)
    const undo = geo_record('shape:undo', 1)
    const shared = geo_record('shape:shared', 2)
    const move = geo_record('shape:move', 3)
    const twice = geo_record('shape:twice', 4)
    const replies: unknown[] = []
    pen.connection!.server_socket.send = text => replies.push(...JSON.parse(text).data)
    pen.store.put([undo, shared, move, twice])
    await world.advance(100)
    expect(replies[0]).toHaveProperty('action.rebaseWithDiff')
    expect(shape_from_board(world.board, undo.id)).toEqual(shape_as_guest(undo, guest))
    // A second accepted push supersedes part of the stamp's original record.
    pen.store.put([{ ...twice, x: 5 }, { ...shared, x: 5 }])
    await world.advance(100)
    expect(replies).toHaveLength(2)
    const saved = shape_as_guest({ ...twice, x: 5 }, guest)
    expect(shape_from_board(world.board, twice.id)).toEqual(saved)
    world.disconnect(pen)
    pen.store.remove([undo.id, shared.id])
    pen.store.put([{ ...move, x: 4 }, { ...twice, x: 6 }])
    const later = shape_as_guest({ ...shared, x: 7 }, guest)
    peer.store.put([later])
    await world.advance(100)
    await world.restart(false)
    world.connect(pen, guest)
    world.connect(peer)
    await world.advance(200)
    expect(shape_from_board(world.board, undo.id)).toBeUndefined()
    expect(shape_from_board(world.board, shared.id)).toBeUndefined()
    expect(shape_from_board(world.board, move.id)).toEqual(shape_as_guest({ ...move, x: 4 }, guest))
    const final = shape_as_guest({ ...twice, x: 6 }, guest)
    expect(shape_from_board(world.board, twice.id)).toEqual(final)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('a move after an unanswered create survives an expired receipt', async () => {
  const world = new PendingWorld(717)
  try {
    const pen = world.add_client('pen')
    const peer = world.add_client('peer')
    world.connect(peer)
    world.connect(pen)
    await world.advance(100)
    const shape = geo_record('shape:parked', 1)
    world.drop_ack_for.add(pen.name)
    const shared = geo_record('shape:shared', 10)
    pen.store.put([shape, shared])
    await world.advance(100)
    expect(world.acks_lost).toBe(1)
    world.disk['board']!['db']!.exec('DELETE FROM canvas_receipts')
    const moved = { ...shape, x: 2 }
    pen.store.put([moved, { ...shared, x: 20 }])
    const later = { ...shared, x: 30 }
    peer.store.put([later])
    await world.advance(100)
    world.connect(pen)
    await world.advance(200)
    expect(shape_from_board(world.board, shape.id)).toEqual(moved)
    expect(shape_from_board(world.board, shared.id)).toEqual({ ...shared, x: 20 })
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('an acknowledged move does not block the next offline move over a peer', async () => {
  const world = new PendingWorld(718)
  try {
    const pen = world.add_client('pen')
    const peer = world.add_client('peer')
    world.connect(pen)
    world.connect(peer)
    await world.advance(100)
    const shape = geo_record('shape:shared', 1)
    pen.store.put([{ ...shape, x: 0 }])
    await world.advance(100)
    pen.store.put([shape])
    await world.advance(100)
    expect(peer.store.get(shape.id)).toEqual(shape)
    world.disconnect(pen)
    pen.store.put([{ ...shape, x: 2 }])
    peer.store.put([{ ...shape, x: 3, y: 4 }])
    await world.advance(100)
    world.connect(pen)
    await world.advance(200)
    expect(shape_from_board(world.board, shape.id)).toEqual({ ...shape, x: 2, y: 4 })
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('silent loss hands the stream to the next socket and replays only offline ink', async () => {
  const world = new PendingWorld(719)
  try {
    const pen = world.add_client('pen')
    const peer = world.add_client('peer')
    world.connect(peer)
    world.connect(pen)
    await world.advance(100)
    const old = pen.connection!.server_socket
    old.send = () => {}
    const saved = geo_record('shape:saved', 1)
    pen.store.put([saved])
    await world.advance(100)
    expect(shape_from_board(world.board, saved.id)).toEqual(saved)

    // The page changed networks. The room still has the old open socket.
    pen.connection = null
    pen.socket.status_set('offline')
    const offline = geo_record('shape:offline', 2)
    pen.store.put([offline])
    const later = { ...saved, x: 5 }
    peer.store.put([later])
    await world.advance(50)
    expect(old.readyState).toBe(1)
    const clock = world.board.document_state().clock
    // A fresh transport session prevents Board.session_open replacing it by id.
    Object.assign(pen, { session_id: 'replacement' })
    world.connect(pen)
    await world.advance(200)
    expect(old.readyState).toBe(3)
    expect(pen.connection).not.toBeNull()
    expect(world.connects.filter(c => c.client === pen.name)).toHaveLength(2)
    const pushed = world.sent_pushes.filter(p => p.client === pen.name)
      .map(p => Object.keys(p.diff))
    expect(pushed).toEqual([[saved.id], [offline.id]])
    expect(world.board.document_state().clock).toBe(clock + 1)
    expect(shape_from_board(world.board, saved.id)).toEqual(later)
    expect(shape_from_board(world.board, offline.id)).toEqual(offline)
    world.assert_converged()
  } finally {
    world.close()
  }
})

test('stage retries exhausted drawing upload after reconnecting (seed 108454)', async () => {
  await simulate({ seed: 108454, steps_count: 497 })
}, 120_000)
