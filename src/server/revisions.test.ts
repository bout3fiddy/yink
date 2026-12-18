// Revisions.tla, at the native board's observable boundary. Each agent edit or Undo commits
// its records, its document marker/trail, its revision entry and its replay receipt in one
// synchronous board transaction: no pending intent, no write queue, no recovery phase.
//
// Interface for the CODE role:
// - `NativeScene.edit(edit, authorized)` and `NativeScene.revert(sequence, seen, authorized)`
//   commit synchronously inside one board-file transaction and return `NativeOutcome` directly
//   (no Promise, no write queue or `writes_queued_max`, no `busy`, no `recover()`).
// - `revision_write` in `native_edit_revision.ts` runs synchronously inside one room/storage
//   transaction, rolling back both records and revision state on schema rejection or storage
//   fault. `revision_settle` stays only for importing a 1.13.0 `native.journal` left pending.
// - Until stage `accept`, `native.journal` and `board.snapshot` stay mirrored and readable by
//   1.13.0, and `disk.read('native.journal')` returns the settled journal (`pending: null`).

import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createTLSchema,
  PageRecordType,
  TLDOCUMENT_ID,
  toRichText as schema_text,
} from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import { segment_points, segments_free } from '../shared/ink_points'
import { native_marker_read } from '../shared/native_scene'
import { whiteboard_protocol } from '../shared/whiteboard'
import { SimulatedCrash } from '../simulation/simulated_disk'
import {
  registry_environment_simulated,
  type SimulatedRegistryEnvironment,
} from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'
import { revisions_retained_max } from './native_edit_revision'
import { record_canonical, type SceneRecord } from './native_room_view'
import type { NativeEdit } from './native_scene'
import { disk_open, envelope_decode, envelope_encode, type Disk } from './storage'

const key = '2'.repeat(64)
const owner = 'revisions-owner'
const page_id = PageRecordType.createId('page')
const schema = createTLSchema()
const sync_protocol_version = 8

type Point = { x: number; y: number; z: number }
type Json = Record<string, any>

const rough_points: Point[] = [
  { x: 0, y: 0, z: 0.31 },
  { x: 98, y: 3, z: 0.47 },
  { x: 101, y: 77, z: 0.52 },
  { x: 2, y: 80, z: 0.29 },
]
const tidy_points: Point[] = [
  { x: 0, y: 0, z: 0.5 },
  { x: 100, y: 0, z: 0.5 },
  { x: 100, y: 80, z: 0.5 },
  { x: 0, y: 80, z: 0.5 },
]

function stroke(id: string, points: Point[], x = 100): SceneRecord {
  return {
    id, typeName: 'shape', type: 'draw', x, y: 100, rotation: 0, index: 'a1',
    parentId: page_id, isLocked: false, opacity: 1, meta: {},
    props: {
      color: 'black', fill: 'none', dash: 'draw', size: 'm', segments: segments_free(points),
      isComplete: true, isClosed: false, isPen: true, scale: 1, scaleX: 1, scaleY: 1,
    },
  }
}

function box(id: string, x = 220, label = 'Box', index = 'a2'): SceneRecord {
  return {
    id, typeName: 'shape', type: 'geo', x, y: 100, rotation: 0, index,
    parentId: page_id, isLocked: false, opacity: 1, meta: {},
    props: {
      geo: 'rectangle', dash: 'draw', url: '', w: 120, h: 60, growY: 0, scale: 1,
      flipX: false, flipY: false, labelColor: 'black', color: 'black', fill: 'none',
      size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      richText: schema_text(label),
    },
  }
}

function http_request(action: string, token: string, data?: object): Request {
  const body = data ? JSON.stringify(data) : undefined
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: data ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': owner,
      ...(body
        ? { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` }
        : {}),
    },
  })
}

type Native = {
  readonly env: SimulatedRegistryEnvironment
  registry: BoardRegistry
  session: string
  host: string
  run: (req: Request) => Promise<Response>
}

const registries: BoardRegistry[] = []
const boards_open: Board[] = []
const temp_dirs: string[] = []

afterEach(() => {
  for (const board of boards_open.splice(0)) board.destroy()
  for (const registry of registries.splice(0)) registry.destroy()
  for (const dir of temp_dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function temp_dir(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `revisions-${label}-`))
  temp_dirs.push(dir)
  return dir
}

async function native_linked(): Promise<Native> {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const fields = { owner, protocol: whiteboard_protocol }
  const response = await whiteboard_route(
    http_request('link', key, fields), registry, 'default', key, true,
  )
  const binding = (await response.json()) as Json
  const session = String(binding.session)
  const native: Native = { env, registry, session, host: String(binding.token), run: null! }
  native.run = (req: Request) => whiteboard_route(req, native.registry, session, key, true)
  return native
}

function board_of(native: Native): Board {
  const lookup = native.registry.board(native.session)
  assert(lookup.kind === 'board', 'the native board opens')
  return lookup.board
}

function restart(native: Native, orderly: boolean): void {
  const index = registries.indexOf(native.registry)
  assert(index >= 0, 'the registry is open')
  registries.splice(index, 1)
  if (orderly) native.registry.close()
  else native.registry.destroy()
  native.env.disk.revive()
  for (const disk of native.env.disks.values()) disk.revive()
  native.registry = BoardRegistry.open(native.env)
  registries.push(native.registry)
}

function timers_settle(native: Native): void {
  const time = native.env.time as VirtualTime
  let ran = 0
  while (ran < 100 && time.run_next_elapsed(time.elapsed_ms() + 60_000)) ran += 1
  assert(ran < 100, 'the timers settle')
}

function human(board: Board) {
  const socket = { readyState: 1, send: (_data: string) => {}, close: () => {} }
  let clock = 0
  const send = (message: object) =>
    board.session_message('ipad-rev', socket as never, JSON.stringify(message))
  assert(board.session_open('ipad-rev', 'draw', socket as never), 'the iPad connects')
  send({
    type: 'connect', connectRequestId: 'connect', lastServerClock: 0,
    protocolVersion: sync_protocol_version, schema: schema.serialize(),
  })
  return (item: SceneRecord) => {
    clock += 1
    send({ type: 'push', clientClock: clock, diff: { [item.id]: ['put', item] } })
  }
}

const record = (board: Board, id: string): SceneRecord | undefined =>
  board.shapes().find((shape) => shape.id === id) as SceneRecord | undefined

const kept_points = (item: unknown) =>
  segment_points(((item as { props: Json }).props as Json).segments[0])

const packed = (points: Point[]) => segment_points(segments_free(points)[0]!)

const is_thenable = (value: unknown): boolean =>
  typeof (value as { then?: unknown } | null)?.then === 'function'

async function scene(native: Native): Promise<Json> {
  const response = await native.run(http_request('native/scene', native.host))
  expect(response.status).toBe(200)
  return (await response.json()) as Json
}

function journal_json(disk: Disk): Json {
  const bytes = disk.read('native.journal')
  assert(bytes !== null, 'native.journal exists')
  const decoded = envelope_decode(bytes, 'native')
  assert(decoded.ok, 'native.journal decodes')
  return JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as Json
}

function snapshot_marker_seq(disk: Disk): number {
  const bytes = disk.read('board.snapshot')
  assert(bytes !== null, 'board.snapshot exists')
  const decoded = envelope_decode(bytes, 'board')
  assert(decoded.ok, 'board.snapshot decodes')
  const snapshot = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as {
    documents: Array<{ state: { id: string; meta?: unknown } }>
  }
  const doc = snapshot.documents.find((entry) => entry.state.id === TLDOCUMENT_ID)
  return native_marker_read(doc?.state.meta)?.sequence ?? 0
}

async function edit_bundle(native: Native, request_id = 'atomic-edit-1'): Promise<Json> {
  const read = await scene(native)
  const rough = read.records.find((r: SceneRecord) => r.id === 'shape:rough') as SceneRecord
  const props = rough.props as Json
  const tidied = {
    ...rough,
    meta: { view: { on_tap: { control: 'labels', value: 'on' } } },
    props: { ...props, segments: [{ type: 'free', points: tidy_points }] },
  }
  const controls = [{ id: 'labels', label: 'Labels', kind: 'toggle' }]
  return {
    request_id,
    base_sequence: read.base_sequence,
    adds: [box('shape:new-box')],
    updates: [{ record: tidied, base_hash: read.hashes['shape:rough'] }],
    deletes: [],
    view_controls: { ...read.view_controls, controls },
  }
}

async function seed_with_stroke(): Promise<{ native: Native; edit: Json }> {
  const native = await native_linked()
  human(board_of(native))(stroke('shape:rough', rough_points))
  timers_settle(native)
  const edit = await edit_bundle(native)
  return { native, edit }
}

async function verify_failed_edit(native: Native, edit: Json): Promise<void> {
  const disk = native.env.disks.get(native.session)!
  for (const after_crash of [false, true]) {
    if (after_crash) restart(native, false)
    const board = board_of(native)
    expect(board.shapes()).toHaveLength(1)
    expect(kept_points(record(board, 'shape:rough')!)).toEqual(packed(rough_points))
    expect(board.native.revision).toBe(0)
    expect(native_marker_read(board.native_document_meta())).toBeNull()
    const current = await scene(native)
    expect(current.base_sequence).toBe(1)
    expect(current.view_controls.controls).toEqual([])
    const saved = journal_json(disk)
    expect([saved.pending, saved.sequence_next, saved.id_sequence_next]).toEqual([null, 1, 1])
    expect(saved.entries).toEqual([])
  }
  const retry = (await (
    await native.run(http_request('native/edit', native.host, edit))
  ).json()) as Json
  expect([retry.result, retry.sequence]).toEqual(['written', 1])
  expect(retry.minted[0].id).toMatch(/-1$/)
  expect(board_of(native).shapes()).toHaveLength(2)
  const undo = await native.run(
    http_request(`native/revert?session=${native.session}`, '', { sequence: 1, seen: 1 }),
  )
  expect(undo.status).toBe(200)
  expect(board_of(native).shapes()).toHaveLength(1)
  expect(kept_points(record(board_of(native), 'shape:rough')!)).toEqual(packed(rough_points))
}

test('a fault in the one commit leaves neither records nor revision; the retry lands once',
  async () => {
    for (let fault_at = 0; fault_at <= 2; fault_at += 1) {
      const { native, edit } = await seed_with_stroke()
      const disk = native.env.disks.get(native.session)!
      let writes = 0
      disk.dies_on_fault = false
      disk.on_write = () => {
        writes += 1
        disk.write_fault_armed = writes === fault_at
      }
      disk.write_fault_armed = fault_at === 0
      const answer = await native.run(http_request('native/edit', native.host, edit))
      disk.on_write = () => undefined
      disk.write_fault_armed = false
      if (answer.status === 503) {
        await verify_failed_edit(native, edit)
        continue
      }
      expect([fault_at > 0, answer.status]).toEqual([true, 200])
      expect(journal_json(disk).pending).toBeNull()
      restart(native, false)
      expect(board_of(native).shapes()).toHaveLength(2)
      expect(board_of(native).native.revision).toBe(1)
      const retry = (await (
        await native.run(http_request('native/edit', native.host, edit))
      ).json()) as Json
      expect([retry.result, retry.sequence]).toEqual(['replayed', 1])
    }
  })

async function verify_failed_undo(native: Native, original: string): Promise<void> {
  const disk = native.env.disks.get(native.session)!
  for (const after_crash of [false, true]) {
    if (after_crash) restart(native, false)
    const board = board_of(native)
    expect(board.native.revision).toBe(1)
    expect(board.shapes()).toHaveLength(2)
    expect(kept_points(record(board, 'shape:rough')!)).toEqual(packed(tidy_points))
    expect(native_marker_read(board.native_document_meta())).toEqual({ sequence: 1, reverts: null })
    const saved = journal_json(disk)
    expect([saved.pending, saved.sequence_next, saved.entries[0].reverted_by])
      .toEqual([null, 2, null])
  }
  const retry = await native.run(
    http_request(`native/revert?session=${native.session}`, '', { sequence: 1, seen: 1 }),
  )
  expect(retry.status).toBe(200)
  expect(await retry.json()).toMatchObject({ result: 'written', sequence: 2, reverts: 1 })
  expect(board_of(native).shapes()).toHaveLength(1)
  expect(record_canonical(record(board_of(native), 'shape:rough')!)).toBe(original)
}

test('a fault in Undo commit leaves neither records nor revision; the retry reverts once',
  async () => {
    for (let fault_at = 0; fault_at <= 2; fault_at += 1) {
      const { native, edit } = await seed_with_stroke()
      const original = record_canonical(record(board_of(native), 'shape:rough')!)
      expect((await native.run(http_request('native/edit', native.host, edit))).status).toBe(200)
      timers_settle(native)
      const disk = native.env.disks.get(native.session)!
      let writes = 0
      disk.dies_on_fault = false
      disk.on_write = () => {
        writes += 1
        disk.write_fault_armed = writes === fault_at
      }
      disk.write_fault_armed = fault_at === 0
      const route = `native/revert?session=${native.session}`
      const answer = await native.run(http_request(route, '', { sequence: 1, seen: 1 }))
      disk.on_write = () => undefined
      disk.write_fault_armed = false
      if (answer.status === 503) {
        await verify_failed_undo(native, original)
        continue
      }
      expect([fault_at > 0, answer.status]).toEqual([true, 200])
      expect(journal_json(disk).pending).toBeNull()
      restart(native, false)
      expect(board_of(native).native.revision).toBe(2)
      expect(board_of(native).shapes()).toHaveLength(1)
      const again = (await (
        await native.run(http_request(route, '', { sequence: 1 }))
      ).json()) as Json
      expect([again.code, again.sequence]).toEqual(['already_reverted', 2])
    }
  })

test('every disk write during edits and Undo is settled with room and journal in agreement',
  async () => {
    const { native, edit } = await seed_with_stroke()
    const disk = native.env.disks.get(native.session)!
    const violations: string[] = []
    let observed = 0
    disk.on_write = (name) => {
      observed += 1
      const saved = journal_json(disk)
      if (saved.pending !== null) violations.push(`${name}: pending is non-null`)
      const room_seq = snapshot_marker_seq(disk)
      const journal_seq = saved.sequence_next - 1
      if (room_seq !== journal_seq) {
        violations.push(`${name}: room seq ${room_seq} != journal seq ${journal_seq}`)
      }
    }
    const revert = (sequence: number) =>
      native.run(http_request(`native/revert?session=${native.session}`, '', { sequence }))
    expect((await native.run(http_request('native/edit', native.host, edit))).status).toBe(200)
    expect((await revert(1)).status).toBe(200)
    expect((await revert(2)).status).toBe(200)
    const read = await scene(native)
    const remove = {
      request_id: 'delete-rough-4', base_sequence: read.base_sequence,
      adds: [], updates: [],
      deletes: [{ id: 'shape:rough', base_hash: read.hashes['shape:rough'] }],
    }
    expect((await native.run(http_request('native/edit', native.host, remove))).status).toBe(200)
    disk.on_write = () => undefined
    expect(observed).toBeGreaterThanOrEqual(4)
    expect(violations).toEqual([])
  })

test('a crash right after the single commit keeps records and revision; retry replays cleanly',
  async () => {
    for (const kind of ['add_update', 'delete_only'] as const) {
      const { native, edit } = await seed_with_stroke()
      const read = await scene(native)
      const body = kind === 'add_update' ? edit : {
        request_id: 'delete-crash-1', base_sequence: read.base_sequence,
        adds: [], updates: [],
        deletes: [{ id: 'shape:rough', base_hash: read.hashes['shape:rough'] }],
      }
      const disk = native.env.disks.get(native.session)!
      disk.on_write = () => {
        disk.dead = true
        throw new SimulatedCrash()
      }
      const lost = await native.run(http_request('native/edit', native.host, body))
      expect(lost.status).toBe(503)
      disk.on_write = () => undefined
      restart(native, false)
      expect(board_of(native).native.revision).toBe(1)
      expect(journal_json(disk).pending).toBeNull()
      expect(board_of(native).shapes()).toHaveLength(kind === 'add_update' ? 2 : 0)

      let replay_writes = 0
      disk.on_write = () => { replay_writes += 1 }
      const replay = (await (
        await native.run(http_request('native/edit', native.host, body))
      ).json()) as Json
      disk.on_write = () => undefined
      expect([replay.result, replay.sequence, replay_writes]).toEqual(['replayed', 1, 0])
      if (kind === 'add_update') expect(replay.minted).toHaveLength(1)
      expect(board_of(native).shapes()).toHaveLength(kind === 'add_update' ? 2 : 0)
      if (kind === 'delete_only') {
        const undo = (await (
          await native.run(
            http_request(`native/revert?session=${native.session}`, '', { sequence: 1 }),
          )
        ).json()) as Json
        expect([undo.code, undo.conflicts[0].reason]).toEqual(['conflict', 'changed_since'])
        expect(board_of(native).shapes()).toHaveLength(0)
      }
    }
  })

test('edits and reverts commit synchronously without a queue, busy refusal, or pending state',
  async () => {
    const { native } = await seed_with_stroke()
    const board = board_of(native)
    const disk = native.env.disks.get(native.session)!
    const read = board.native.scene_read()
    const rough = read.records.find((r) => r.id === 'shape:rough')!
    const tidied: SceneRecord = {
      ...rough, props: { ...(rough.props as Json), segments: segments_free(tidy_points) },
    }
    const edit: NativeEdit = {
      request_id: 'sync-edit-01',
      base_sequence: read.base_sequence,
      request: {
        adds: [box('shape:new-sync')],
        updates: [{ record: tidied, base_hash: read.hashes['shape:rough']! }],
        deletes: [],
      },
    }
    const edited = board.native.edit(edit, () => true)
    expect(is_thenable(edited)).toBe(false)
    expect(board.native.revision).toBe(1)
    expect(board.shapes()).toHaveLength(2)
    expect(kept_points(record(board, 'shape:rough')!)).toEqual(packed(tidy_points))
    expect(board.native.scene_read().base_sequence).toBe(2)
    expect([journal_json(disk).pending, journal_json(disk).sequence_next]).toEqual([null, 2])
    expect((await edited).kind).toBe('written')

    const reverted = board.native.revert(1, 1, () => true)
    expect(is_thenable(reverted)).toBe(false)
    expect(board.native.revision).toBe(2)
    expect(board.shapes()).toHaveLength(1)
    expect(kept_points(record(board, 'shape:rough')!)).toEqual(packed(rough_points))
    expect(await reverted).toMatchObject({ kind: 'written', sequence: 2, reverts: 1 })

    const burst_count = 20
    const pending = Array.from({ length: burst_count }, (_, n) =>
      board.native.edit({
        request_id: `burst-edit-${String(n).padStart(2, '0')}`,
        base_sequence: board.native.scene_read().base_sequence,
        request: { adds: [box('shape:new-burst', n * 20, `B${n}`)], updates: [], deletes: [] },
      }, () => true),
    )
    const outcomes = await Promise.all(pending)
    expect(outcomes.map((one) => one.kind)).toEqual(Array(burst_count).fill('written'))
    expect(board.native.revision).toBe(2 + burst_count)
    expect(board.shapes()).toHaveLength(1 + burst_count)
    expect(journal_json(disk).entries.map((entry: Json) => entry.sequence))
      .toEqual(Array.from({ length: revisions_retained_max }, (_, i) => 15 + i))
  })

test('schema rejection, CAS conflict and dry run write nothing and reserve no minted id',
  async () => {
    const { native } = await seed_with_stroke()
    const disk = native.env.disks.get(native.session)!
    const read = await scene(native)
    const writes: string[] = []
    disk.on_write = (name) => { writes.push(name) }

    const dry = await native.run(http_request('native/edit', native.host, {
      request_id: 'dry-check-01', base_sequence: read.base_sequence, dry_run: true,
      adds: [box('shape:new-dry')], updates: [], deletes: [],
    }))
    expect((await dry.json()) as Json).toMatchObject({ result: 'checked' })

    const invalid = await native.run(http_request('native/edit', native.host, {
      request_id: 'bad-schema-1', base_sequence: read.base_sequence,
      adds: [{ ...box('shape:new-bad'), props: { ...(box('shape:new-bad').props as Json),
        dash: 'zigzag' } }],
      updates: [], deletes: [],
    }))
    expect(invalid.status).toBe(400)
    expect(((await invalid.json()) as Json).code).toBe('invalid_records')

    const stale = await native.run(http_request('native/edit', native.host, {
      request_id: 'stale-cas-01', base_sequence: read.base_sequence, adds: [], deletes: [],
      updates: [{ record: { id: 'shape:rough', type: 'draw', x: 500 }, base_hash: '0'.repeat(64) }],
    }))
    expect(stale.status).toBe(409)
    expect(writes).toEqual([])
    expect([journal_json(disk).sequence_next, journal_json(disk).id_sequence_next]).toEqual([1, 1])

    disk.on_write = () => undefined
    const ok = (await (await native.run(http_request('native/edit', native.host, {
      request_id: 'valid-add-01', base_sequence: read.base_sequence,
      adds: [box('shape:new-ok')], updates: [], deletes: [],
    }))).json()) as Json
    expect([ok.result, ok.sequence]).toEqual(['written', 1])
    expect(ok.minted[0].id).toMatch(/-1$/)
  })

function real_board_open(dir: string, time: VirtualTime): Board {
  const board = Board.open({ time, disk: disk_open(dir) })
  boards_open.push(board)
  return board
}

function real_board_close(board: Board, orderly: boolean): void {
  const index = boards_open.indexOf(board)
  if (index >= 0) boards_open.splice(index, 1)
  if (orderly) board.close()
  else board.destroy()
}

// Builds 1.13.0 crash artifacts (board.snapshot + native.journal with pending entry, no SQLite).
async function legacy_pending_seed(mode: 'applied' | 'unapplied' | 'delete_applied') {
  const time = new VirtualTime()
  const staging = temp_dir(`seed-${mode}`)
  const seed_disk = disk_open(staging)
  Board.initialize_native(seed_disk, '0000000000000001', '0000000000000002')
  const board = real_board_open(staging, time)
  human(board)(stroke('shape:rough', rough_points))
  real_board_close(board, true)
  const snap_before = fs.readFileSync(path.join(staging, 'board.snapshot'))
  const before_json = journal_json(disk_open(staging))

  const editing = real_board_open(staging, time)
  const read = editing.native.scene_read()
  const rough = read.records.find((r) => r.id === 'shape:rough')!
  const edit: NativeEdit = mode === 'delete_applied'
    ? {
        request_id: 'legacy-pend-1', base_sequence: read.base_sequence,
        request: { adds: [], updates: [],
          deletes: [{ id: 'shape:rough', base_hash: read.hashes['shape:rough']! }] },
      }
    : {
        request_id: 'legacy-pend-1', base_sequence: read.base_sequence,
        request: {
          adds: [box('shape:new-legacy')],
          updates: [{
            record: { ...rough, props: { ...(rough.props as Json),
              segments: segments_free(tidy_points) } },
            base_hash: read.hashes['shape:rough']!,
          }],
          deletes: [],
        },
      }
  expect((await editing.native.edit(edit, () => true)).kind).toBe('written')
  real_board_close(editing, true)

  const snap_after = fs.readFileSync(path.join(staging, 'board.snapshot'))
  const after_json = journal_json(disk_open(staging))
  const pending_json = {
    ...before_json,
    id_sequence_next: after_json.id_sequence_next,
    entries: [],
    pending: { entry: after_json.entries[0], id_sequence_next: after_json.id_sequence_next },
  }
  const target = temp_dir(`import-${mode}`)
  fs.writeFileSync(path.join(target, 'board.snapshot'),
    mode === 'unapplied' ? snap_before : snap_after)
  const payload = new TextEncoder().encode(JSON.stringify(pending_json))
  fs.writeFileSync(path.join(target, 'native.journal'),
    envelope_encode({ kind: 'native', label: '-', payload }))
  return { dir: target, time, edit, minted_id: after_json.entries[0].changes[0][0] as string }
}

test('a 1.13.0 journal left pending is settled from the room on import, never re-emits pending',
  async () => {
    for (const mode of ['applied', 'unapplied', 'delete_applied'] as const) {
      const { dir, time, edit, minted_id } = await legacy_pending_seed(mode)
      const board = real_board_open(dir, time)
      const landed = mode !== 'unapplied'
      expect(board.native.revision).toBe(landed ? 1 : 0)
      expect(journal_json(disk_open(dir)).pending).toBeNull()
      const expected_shapes = mode === 'applied' ? 2 : mode === 'unapplied' ? 1 : 0
      expect(board.shapes()).toHaveLength(expected_shapes)

      const retry = await board.native.edit(edit, () => true)
      expect(retry).toMatchObject({ kind: landed ? 'replayed' : 'written', sequence: 1 })
      if (mode === 'applied') {
        expect(retry.kind === 'replayed' && retry.minted[0]?.id).toBe(minted_id)
      }
      if (mode === 'unapplied') {
        expect(retry.kind === 'written' && retry.minted[0]?.id).not.toBe(minted_id)
      }
      const undo = await board.native.revert(1, 1, () => true)
      if (mode === 'delete_applied') {
        expect(undo.kind).toBe('refused')
        expect(board.shapes()).toHaveLength(0)
      } else {
        expect(undo).toMatchObject({ kind: 'written', sequence: 2, reverts: 1 })
        expect(board.shapes()).toHaveLength(1)
      }
      real_board_close(board, true)
    }
  })

function copy_old_board_files(from: string, to: string): void {
  for (const name of ['board.snapshot', 'native.journal'] as const) {
    fs.copyFileSync(path.join(from, name), path.join(to, name))
  }
}

async function roll_past_window(board: Board): Promise<void> {
  for (let i = 0; i < revisions_retained_max; i += 1) {
    const next = await board.native.edit({
      request_id: `roll-edit-${String(i).padStart(2, '0')}`,
      base_sequence: board.native.scene_read().base_sequence,
      request: { adds: [box('shape:new-roll', 40 + i * 20, `R${i}`)], updates: [], deletes: [] },
    }, () => true)
    expect(next.kind).toBe('written')
  }
}

// Release 1.13.0 opens ONLY board.snapshot + native.journal (no board.sqlite), edits, saves.
async function roundtrip_v113(dir: string, time: VirtualTime, expected_hash: string) {
  const dir_113 = temp_dir('v113')
  copy_old_board_files(dir, dir_113)
  const old_board = real_board_open(dir_113, time)
  expect([old_board.document_state().hash, old_board.native.revision]).toEqual([expected_hash, 3])
  const edit4: NativeEdit = {
    request_id: 'v113-edit-004', base_sequence: 4,
    request: { adds: [box('shape:new-113', 360, 'Old', 'a3')], updates: [], deletes: [] },
  }
  expect(await old_board.native.edit(edit4, () => true))
    .toMatchObject({ kind: 'written', sequence: 4 })
  real_board_close(old_board, true)
  copy_old_board_files(dir_113, dir)
  return edit4
}

test('edits and Undo survive a real-disk crash and round-trip cleanly through release 1.13.0',
  async () => {
    const time = new VirtualTime()
    const dir = temp_dir('roundtrip')
    Board.initialize_native(disk_open(dir), '0000000000000001', '0000000000000002')
    let board = real_board_open(dir, time)
    human(board)(stroke('shape:rough', rough_points))
    real_board_close(board, true)

    board = real_board_open(dir, time)
    const read1 = board.native.scene_read()
    const rough1 = read1.records.find((r) => r.id === 'shape:rough')!
    const edit1: NativeEdit = {
      request_id: 'real-edit-001', base_sequence: read1.base_sequence,
      request: {
        adds: [],
        updates: [{ record: { ...rough1, x: 250 }, base_hash: read1.hashes['shape:rough']! }],
        deletes: [],
      },
    }
    expect(await board.native.edit(edit1, () => true))
      .toMatchObject({ kind: 'written', sequence: 1 })
    real_board_close(board, false)

    board = real_board_open(dir, time)
    expect([board.native.revision, record(board, 'shape:rough')?.x]).toEqual([1, 250])
    expect(await board.native.edit(edit1, () => true))
      .toMatchObject({ kind: 'replayed', sequence: 1 })
    expect(await board.native.revert(1, 1, () => true))
      .toMatchObject({ kind: 'written', sequence: 2, reverts: 1 })
    real_board_close(board, false)

    board = real_board_open(dir, time)
    expect([board.native.revision, record(board, 'shape:rough')?.x]).toEqual([2, 100])
    expect(await board.native.revert(1, undefined, () => true))
      .toEqual({ kind: 'already_reverted', sequence: 2 })
    expect(await board.native.revert(2, 2, () => true))
      .toMatchObject({ kind: 'written', sequence: 3, reverts: 2 })
    expect(record(board, 'shape:rough')?.x).toBe(250)
    const hash_after_3 = board.document_state().hash
    real_board_close(board, true)

    const edit4 = await roundtrip_v113(dir, time, hash_after_3)

    // Re-upgrade imports 1.13.0's changes, replays seq 4, undoes it, and enforces NoReturn.
    board = real_board_open(dir, time)
    expect([board.native.revision, board.shapes().length]).toEqual([4, 2])
    expect(await board.native.edit(edit4, () => true))
      .toMatchObject({ kind: 'replayed', sequence: 4 })
    expect(await board.native.revert(4, 4, () => true))
      .toMatchObject({ kind: 'written', sequence: 5, reverts: 4 })
    expect(board.shapes()).toHaveLength(1)
    await roll_past_window(board)
    real_board_close(board, false)

    board = real_board_open(dir, time)
    const count = board.shapes().length
    expect(await board.native.edit(edit1, () => true)).toEqual({ kind: 'replay_expired' })
    expect(await board.native.edit(edit1, () => true)).toEqual({ kind: 'replay_expired' })
    expect(board.shapes()).toHaveLength(count)
    real_board_close(board, true)
  })
