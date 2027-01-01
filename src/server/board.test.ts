import { afterEach, expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import { png_make, red } from '../../tests/picture_file'
import { picture_asset_id } from '../shared/board_picture'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { socket_minimal } from './http'

const schema = createTLSchema().serialize()
const registries: BoardRegistry[] = []
afterEach(() => { for (const registry of registries.splice(0)) registry.destroy() })
const picture = (shade: number) =>
  png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])
function image_shape(id: string, asset_id: string, parent: string) {
  return {
    id, typeName: 'shape', type: 'image', parentId: parent, index: 'a1',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { assetId: asset_id, w: 3, h: 2, playing: true, url: '', crop: null,
      flipX: false, flipY: false, altText: '' },
  }
}
function peer_open(board: Board, sid: string) {
  const raw = { readyState: WebSocket.OPEN as number, send: (_message: string) => {},
    close() { this.readyState = WebSocket.CLOSED } }
  const page = socket_minimal(raw)
  expect(board.session_open(sid, 'draw', page)).toBe(true)
  board.session_message(sid, page, JSON.stringify({
    type: 'connect', connectRequestId: sid, lastServerClock: 0, protocolVersion: 8, schema,
  }))
  let clock = 0
  return (diff: Record<string, unknown>) => {
    clock += 1
    board.session_message(sid, page, JSON.stringify({ type: 'push', clientClock: clock, diff }))
  }
}
test('a picture put or erased before a restart stays until its day passes', () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('Pictures across a restart')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const board = () => {
    const found = registry.board(session)
    if (found.kind !== 'board') throw new Error(found.kind)
    return found.board
  }
  const restart = () => {
    registry.close()
    registry = BoardRegistry.open(env)
    registries.push(registry)
  }
  const fresh = board().picture_put(picture(1), null)
  const erased = board().picture_put(picture(2), null)
  const stale = board().picture_put(picture(3), null)
  if (typeof fresh === 'string' || typeof erased === 'string' || typeof stale === 'string')
    throw new Error('not kept')
  const page = board().native.scene_read().records.find((r) => r.typeName === 'page')!.id
  const push = peer_open(board(), 'pad')
  push({ 'shape:img-erased': ['put', image_shape(
    'shape:img-erased', picture_asset_id(erased.hash), page)] })
  push({ 'shape:img-erased': ['remove'] })
  restart()
  expect(board().picture_kept(fresh.hash)).toBe(true)
  expect(board().picture_kept(erased.hash)).toBe(true)
  const after = peer_open(board(), 'pad-2')
  after({ 'shape:img-undo': ['put', image_shape(
    'shape:img-undo', picture_asset_id(erased.hash), page)] })
  expect(board().shapes().map((s) => s.id)).toEqual(['shape:img-undo'])
  time.advance(24 * 60 * 60 * 1000 + 1)
  restart()
  expect(board().picture_kept(fresh.hash)).toBe(false)
  expect(board().picture_read(stale.hash)).toBeNull()
  expect(board().picture_kept(erased.hash)).toBe(true)
})
test('a Send naming a heard take is kept whole in one write', async () => {
  const { take_text } = await import('../shared/take')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A heard take')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const found = registry.board(session)
  if (found.kind !== 'board') throw new Error(found.kind)
  const board = found.board
  const take = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  expect(board.takes.hear_next()).toBeNull()
  expect(board.takes.piece({
    take, page: 'page:page', phrase: 1, piece: 0, start_ms: 0, end_ms: 1000,
    ids: ['shape:s1'], closed: true, audio: webm.toString('base64'),
  })).toBe('kept')
  expect(board.takes.hear_next()?.whole).toBe(true)
  expect(board.takes.stop(take, 1000)).toBe('kept')
  expect(board.takes.heard(take, 1, 1, 'this box goes here', true)).toBe('kept')

  const disk = env.disks.get(session)!
  let written = 0
  disk.on_write = (name) => {
    if (name !== 'events.state') return
    written += 1
    if (written === 1) disk.write_fault_armed = true
  }
  const ms = time.now_ms().toString(16).padStart(12, '0')
  const request_id = `${ms.slice(0, 8)}-${ms.slice(8)}-7000-8000-000000000001`
  let outcome: ReturnType<Board['queue_event']> | Error
  try {
    outcome = board.queue_event(null, {
      request_id, include_sketch: false, text: take_text(take),
    })
  } catch (error) {
    outcome = error instanceof Error ? error : new Error(String(error))
  }
  expect(outcome).not.toBeInstanceOf(Error)
  if (typeof outcome === 'string' || outcome instanceof Error) return
  expect(outcome.heard).toBe('this box goes here')
  expect(board.events.chat().events.filter((one) => one.request_id === request_id))
    .toHaveLength(1)
})
test('a room write holding a proto key anywhere in its record is refused', async () => {
  const { geo_record, guest_sam } = await import('../../tests/fixtures/canvas_rules_table')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A proto field')
  if (made.kind !== 'created') throw new Error(made.kind)
  const found = registry.board(made.session.id)
  if (found.kind !== 'board') throw new Error(found.kind)
  const board = found.board
  const raw = { readyState: WebSocket.OPEN as number, send: (_message: string) => {},
    close() { this.readyState = WebSocket.CLOSED } }
  const wire = socket_minimal(raw)
  expect(board.session_open('guest', 'draw', wire, guest_sam)).toBe(true)
  board.session_message('guest', wire, JSON.stringify({
    type: 'connect', connectRequestId: 'guest', lastServerClock: 0, protocolVersion: 8, schema,
  }))
  let clock = 0
  const push = (record: unknown) => {
    clock += 1
    board.session_message('guest', wire, JSON.stringify({
      type: 'push', clientClock: clock, diff: { 'shape:guest_sam': ['put', record] } }))
  }
  push(geo_record('shape:guest_sam', 'Box', { guest: guest_sam }))
  expect(board.shapes().map((shape) => shape.id)).toEqual(['shape:guest_sam'])
  const before = board.document_state()
  const held = JSON.parse(JSON.stringify(board.shapes()[0])) as Record<string, unknown>
  held.x = 99
  held.meta = JSON.parse(
    '{"guest":{"id":"aaaaaaaaaaaaaaaa","name":"Sam"},"__proto__":{"stuck":true}}')
  push(held)
  const nested = JSON.parse(JSON.stringify(board.shapes()[0])) as Record<string, unknown>
  nested.x = 55
  nested.props = JSON.parse(
    '{"geo":"rectangle","w":200,"__proto__":{"stuck":true}}')
  push(nested)
  expect(board.document_state()).toEqual(before)
})
test('a journaled approval settles its draft before any late dismiss or cancel', async () => {
  const { multiplayer_route } = await import('./http_multiplayer')
  const { pairing_create } = await import('./pairing')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  env.disk.write_atomic('whiteboard.key', Buffer.from('a'.repeat(64)))
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw new Error('board link failed')
  const session = linked.session.id
  const opened = registry.board(session)
  if (opened.kind !== 'board') throw new Error('board not open')
  const draft = opened.board.multiplayer.draft_create({
    guest_id: 'guest-sam', guest_name: 'Sam', agent: null,
    text: 'Please draw', shapes: [], now_ms: time.now_ms(),
  })
  if (typeof draft === 'string') throw new Error('draft create failed')
  const disk = env.disks.get(session)!
  disk.on_write = (name) => {
    if (name === 'events.state') disk.write_fault_armed = true
  }
  const post = async (sub: string, body: Record<string, unknown>, guest: boolean) => {
    const url = new URL(`http://board.test/api/multiplayer/${sub}?session=${session}`)
    const text = JSON.stringify(body)
    const ctx = guest ? {
      registry, home: null, owner: false, secure: false,
      guest: { id: 'guest-sam', name: 'Sam', admitted_ms: 1, board: session,
        expires_ms: time.now_ms() + 60_000, admitted_order: 1 },
      pairing: pairing_create('127.0.0.1', 5173),
    } : {
      registry, home: null, owner: true, guest: null, secure: false,
      pairing: pairing_create('127.0.0.1', 5173),
    }
    return multiplayer_route(new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
      body: text,
    }), url, ctx)
  }
  try {
    await post('draft/decide', {
      draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept',
    }, false)
  } catch {}
  disk.on_write = undefined
  disk.write_fault_armed = false
  expect(opened.board.events.chat().events.filter((one) => one.approval)).toHaveLength(1)
  const dismissed = await post('draft/decide', {
    draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'dismiss',
  }, false)
  expect(dismissed.ok).toBe(false)
  const cancelled = await post('draft/cancel', { draft_id: draft.id }, true)
  expect(cancelled.ok).toBe(false)
  expect(opened.board.multiplayer.list_drafts().map((one) => one.state))
    .not.toContain('pending')
})

test('a page is let go on its own silence, not on a wall-clock step', async () => {
  const { Prng } = await import('../simulation/prng')
  const { globals_install } = await import('../simulation/virtual_time')
  const time = new VirtualTime()
  const restore = globals_install(time, new Prng(1))
  try {
    const env = registry_environment_simulated(time)
    const registry = BoardRegistry.open(env)
    registries.push(registry)
    const made = registry.create('An idle page')
    if (made.kind !== 'created') throw new Error(made.kind)
    const found = registry.board(made.session.id)
    if (found.kind !== 'board') throw new Error(found.kind)
    const closed: number[] = []
    const raw = { readyState: WebSocket.OPEN as number, send: (_message: string) => {},
      close(code?: number) {
        if (this.readyState === WebSocket.OPEN) closed.push(code ?? 0)
        this.readyState = WebSocket.CLOSED
      },
    }
    const page = socket_minimal(raw)
    expect(found.board.session_open('pen', 'draw', page)).toBe(true)
    found.board.session_message('pen', page, JSON.stringify({
      type: 'connect', connectRequestId: 'pen', lastServerClock: 0, protocolVersion: 8, schema,
    }))
    time.wall_step(3_600_000)
    time.advance(6_000)
    expect(closed).toEqual([])
    time.wall_step(-7_200_000)
    time.advance(14_000)
    expect(closed).toHaveLength(1)
    time.advance(30_000)
    expect(closed).toHaveLength(1)
  } finally {
    restore()
  }
})
test('an unshown picture keeps its day across a wall clock step', () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A wall step')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const board = () => {
    const found = registry.board(session)
    if (found.kind !== 'board') throw new Error(found.kind)
    return found.board
  }
  const fresh = board().picture_put(picture(4), null)
  if (typeof fresh === 'string') throw new Error(fresh)
  time.wall_step(24 * 60 * 60 * 1000 + 1)
  registry.close()
  registry = BoardRegistry.open(env)
  registries.push(registry)
  expect(board().picture_kept(fresh.hash)).toBe(true)
  time.advance(24 * 60 * 60 * 1000 + 1)
  registry.close()
  registry = BoardRegistry.open(env)
  registries.push(registry)
  expect(board().picture_kept(fresh.hash)).toBe(false)
})

test('a failed picture save leaves the board room for the next one', async () => {
  const { pictures_count_max } = await import('../shared/board_picture')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A failed picture save')
  if (made.kind !== 'created') throw new Error(made.kind)
  const found = registry.board(made.session.id)
  if (found.kind !== 'board') throw new Error(found.kind)
  const board = found.board
  const disk = env.disks.get(made.session.id)!
  for (let shade = 0; shade < pictures_count_max - 1; shade++) {
    expect(typeof board.picture_put(picture(shade), null)).toBe('object')
  }
  const write = disk.picture_write.bind(disk)
  let failed = false
  disk.picture_write = (hash: string, bytes: Uint8Array) => {
    write(hash, bytes)
    if (!failed) {
      failed = true
      disk.write_fault_armed = true
    }
  }
  expect(() => board.picture_put(picture(pictures_count_max - 1), null)).toThrow()
  disk.picture_write = write
  expect(disk.picture_hashes()).toHaveLength(pictures_count_max - 1)
  const next = board.picture_put(picture(pictures_count_max + 10), null)
  expect(typeof next).toBe('object')
  if (typeof next === 'object') expect(board.picture_kept(next.hash)).toBe(true)
})

test('words heard before a restart reach their message after a newer take', async () => {
  const { takes_kept_max, takes_text } = await import('../shared/take')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A take heard whole')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const board = () => {
    const found = registry.board(session)
    if (found.kind !== 'board') throw new Error(found.kind)
    return found.board
  }
  const take = (n: number) => `0190f3a2-7c1e-7b0a-9d3e-${String(n).padStart(12, '0')}`
  const spoken = (n: number, audio: string) => ({
    take: take(n), page: 'page:page', phrase: 1, piece: 0, start_ms: 0, end_ms: 1000,
    ids: [] as string[], closed: true, audio,
  })
  const sound = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    .toString('base64')
  board().takes.hear_next()
  expect(board().takes.piece(spoken(1, sound))).toBe('kept')
  expect(board().takes.stop(take(1), 1000)).toBe('kept')
  expect(board().takes.piece(spoken(2, sound))).toBe('kept')
  expect(board().takes.stop(take(2), 1000)).toBe('kept')
  for (let n = 3; n <= takes_kept_max; n += 1) {
    expect(board().takes.piece(spoken(n, ''))).toBe('kept')
  }
  const ms = time.now_ms().toString(16).padStart(12, '0')
  const queued = board().queue_event(null, {
    request_id: `${ms.slice(0, 8)}-${ms.slice(8)}-7000-8000-0000000000a1`,
    include_sketch: false,
    text: takes_text([take(1), take(2)]),
  })
  if (typeof queued === 'string') throw new Error(queued)
  const event_id = queued.id
  expect(board().takes.hear_next()?.take).toBe(take(1))
  expect(board().takes.heard(take(1), 1, 1, 'the words kept of the first take', true))
    .toBe('kept')

  registry.close()
  registry = BoardRegistry.open(env)
  registries.push(registry)
  expect(board().takes.piece(spoken(takes_kept_max + 1, ''))).toBe('kept')
  board().takes_words_keep()

  registry.close()
  registry = BoardRegistry.open(env)
  registries.push(registry)
  expect(board().takes.hear_next()?.take).toBe(take(2))
  expect(board().takes.heard(take(2), 1, 1, 'and the words of the second', true)).toBe('kept')
  board().takes_words_keep()
  const event = board().events.chat().events.find((one) => one.id === event_id)
  expect(event?.takes_heard).toBe('the words kept of the first take and the words of the second')
})

test('a sent selection leaves out an unapproved guest shape', async () => {
  const { document_hash } = await import('../shared/document_hash')
  const { geo_record, guest_sam } = await import('../../tests/fixtures/canvas_rules_table')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A guest selection')
  if (made.kind !== 'created') throw new Error(made.kind)
  const found = registry.board(made.session.id)
  if (found.kind !== 'board') throw new Error(found.kind)
  const board = found.board
  const push = peer_open(board, 'owner')
  push({ 'shape:guest_box': ['put', geo_record('shape:guest_box', 'Guest secret',
    { guest: guest_sam })] })
  push({ 'shape:owner_box': ['put', geo_record('shape:owner_box', 'Owner note')] })
  const shapes = board.shapes()
  const selection = { session: board.session, ids: shapes.map((shape) => shape.id),
    hash: document_hash(shapes) }
  const outcome = board.queue_event(null, {
    request_id: '00000000-0000-7000-8000-000000000001',
    include_sketch: false, text: 'Look here', selection,
  })
  expect(typeof outcome).not.toBe('string')
  const pending = board.events.poll()
  expect(pending).toHaveLength(1)
  expect(pending[0]!.selection?.ids).toEqual(['shape:owner_box'])
  expect(pending[0]!.selected_shapes?.map((shape) => shape.id)).toEqual(['shape:owner_box'])
  expect(JSON.stringify(pending)).not.toContain('Guest secret')
  const own = shapes.find((shape) => shape.id === 'shape:owner_box')!
  const alone = board.queue_event(null, {
    request_id: '00000000-0000-7000-8000-000000000002',
    include_sketch: false, text: 'Owner only',
    selection: { session: board.session, ids: [own.id], hash: document_hash([own]) },
  })
  expect(typeof alone).not.toBe('string')
})

test('a guest selection retries and stays hidden after restart', async () => {
  const { document_hash } = await import('../shared/document_hash')
  const { geo_record, guest_sam } = await import('../../tests/fixtures/canvas_rules_table')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A guest retry')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const board = () => (registry.board(session) as { kind: 'board'; board: Board }).board
  const shape = geo_record('shape:guest_box', 'Guest secret', { guest: guest_sam })
  peer_open(board(), 'owner')({ [shape.id]: ['put', shape] })
  const shapes = board().shapes()
  const selection = { session, ids: shapes.map((one) => one.id), hash: document_hash(shapes) }
  const request = {
    request_id: '00000000-0000-7000-8000-000000000009',
    include_sketch: false, text: 'Look here', selection,
  }
  const sent = board().queue_event(null, request)
  if (typeof sent === 'string') throw new Error(sent)
  const retried = board().queue_event(null, request)
  expect(retried).toEqual(sent)
  expect(sent.selection).toEqual(selection)
  registry.close()
  registry = BoardRegistry.open(env)
  const pending = board().events.poll()
  expect(pending.map((event) => event.id)).toEqual([sent.id])
  expect(pending[0]!.selection).toBeUndefined()
  expect(JSON.stringify(pending)).not.toContain('Guest secret')
})

test('a video shown before its placement stays until its day passes', async () => {
  const { createHash } = await import('node:crypto')
  const { video_admit } = await import('./board_videos')
  const { video_unsent_ms_max } = await import('../shared/chat_video')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('A shown video')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const board = () => {
    const found = registry.board(session)
    if (found.kind !== 'board') throw new Error(found.kind)
    return found.board
  }
  const restart = () => {
    registry.close()
    registry = BoardRegistry.open(env)
    registries.push(registry)
  }
  const bytes = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(128, 7)])
  const hash = createHash('sha256').update(bytes).digest('hex')
  const release = video_admit(session, board().videos, bytes.length)
  if (typeof release === 'string') throw new Error(release)
  try {
    const upload = await board().videos.upload()
    await upload.write(bytes)
    await board().videos.keep(upload, hash)
  } finally {
    release()
  }
  const video = { type: 'video/mp4' as const, bytes: bytes.length, sha256: hash }
  const shown = board().video_record_put({ ...video, width: 1280, height: 720 })
  if (typeof shown === 'string') throw new Error(shown)
  expect(board().video_shown(hash)).not.toBeNull()
  restart()
  expect(board().video_shown(hash)).not.toBeNull()
  time.advance(video_unsent_ms_max + 1)
  restart()
  expect(board().video_shown(hash)).toBeNull()
  expect(board().videos.kept_named(hash)).toBeNull()
})


test('a failed copy keeps the save deadline of the first unsaved edit', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { save_delay_ms } = await import('../shared/constants')
  const { sketch_square, sketch_write } = await import('../simulation/test_sketch')
  const { Board: RealBoard } = await import('./board')
  const { disk_open } = await import('./storage')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-copy-deadline-'))
  const base = disk_open(directory)
  let fail_copy = false
  const disk = {
    ...base,
    write_atomic(
      name: Parameters<typeof base.write_atomic>[0],
      bytes: Uint8Array,
      approval?: boolean,
    ) {
      if (name === 'board.snapshot' && fail_copy) {
        fail_copy = false
        throw new Error('EIO')
      }
      return base.write_atomic(name, bytes, approval)
    },
  }
  const time = new VirtualTime()
  let board: ReturnType<typeof RealBoard.open> | undefined
  try {
    RealBoard.initialize_native(disk, '0000000000000001', '0000000000000002')
    board = RealBoard.open({ disk, time })
    const mirror = () => fs.readFileSync(path.join(directory, 'board.snapshot'))
    const initial = mirror()
    sketch_write(board['room'], (store) => store.put(sketch_square('shape:first', 0)))
    fail_copy = true
    time.advance(save_delay_ms)
    expect(mirror()).toEqual(initial)
    for (let i = 1; i <= 8; i += 1) {
      time.advance(500)
      sketch_write(board['room'], (store) => store.put(sketch_square(`shape:${i}`, i)))
    }
    expect(new TextDecoder().decode(mirror())).toContain('shape:first')
  } finally {
    board?.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})


test('activating a root whose board kept a pending import opens it', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { PageRecordType, toRichText } = await import('@tldraw/tlschema')
  const { board_default_id } = await import('../shared/board_session')
  const { disk_open, envelope_decode, envelope_encode, session_storage } = await import('./storage')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pending-import-'))
  const env = () => ({
    time: new VirtualTime(), disk: disk_open(root), ...session_storage(root),
    id_create: () => '000000000000000a',
  })
  try {
    const registry = BoardRegistry.open(env())
    const found = registry.board(board_default_id)
    if (found.kind !== 'board') throw Error(found.kind)
    const board = found.board
    const box = {
      id: 'shape:pending-box', typeName: 'shape', type: 'geo', x: 10, y: 10, rotation: 0,
      index: 'a2', parentId: PageRecordType.createId('page'), isLocked: false, opacity: 1,
      meta: {},
      props: {
        geo: 'rectangle', dash: 'draw', url: '', w: 100, h: 60, growY: 0, scale: 1,
        flipX: false, flipY: false, labelColor: 'black', color: 'black', fill: 'none',
        size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
        richText: toRichText('Box'),
      },
    }
    const edit = {
      request_id: 'pending-activation-1', base_sequence: board.native.scene_read().base_sequence,
      request: { adds: [box], updates: [], deletes: [] },
    }
    const read = (bytes: Uint8Array) => {
      const decoded = envelope_decode(bytes, 'native')
      if (!decoded.ok) throw Error(decoded.reason)
      return { decoded, journal: JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) }
    }
    const before = read(fs.readFileSync(path.join(root, 'native.journal'))).journal
    expect(board.native.edit(edit as never, () => true)).toMatchObject({ kind: 'written' })
    registry.close()
    const { decoded, journal } = read(fs.readFileSync(path.join(root, 'native.journal')))
    const pending = {
      ...before, entries: [], id_sequence_next: journal.id_sequence_next,
      pending: { entry: journal.entries[0], id_sequence_next: journal.id_sequence_next },
    }
    fs.writeFileSync(path.join(root, 'native.journal'), envelope_encode({
      ...decoded.envelope, payload: new TextEncoder().encode(JSON.stringify(pending)),
    }))
    fs.writeFileSync(path.join(root, 'native.generation'), `n1-${'a'.repeat(32)}`)
    let reopened: ReturnType<typeof BoardRegistry.open> | null = null
    let failure: unknown = null
    try {
      reopened = BoardRegistry.open(env())
    } catch (error) {
      failure = error
    }
    expect(failure).toBeNull()
    reopened?.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a transient sleep record read error leaves the record for retry', async () => {
  const fs = (await import('node:fs')).default
  const os = (await import('node:os')).default
  const path = (await import('node:path')).default
  const { spyOn } = await import('bun:test')
  const { sleep_claim, sleep_file, sleep_write } = await import('./agent_sleep')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-sleep-io-')))
  const directory = path.join(root, 'agents')
  fs.mkdirSync(directory, { mode: 0o700 })
  const session = 'a'.repeat(16)
  const binding = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
  const record = {
    session,
    member: `m-${session}-1`,
    agent: 'Claude',
    resume: crypto.randomUUID(),
    last_active_ms: 1,
  }
  try {
    sleep_write(binding, record)
    const file = sleep_file(binding)
    const real_open = fs.openSync
    const spy = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
      if (args[0] === file) {
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return (real_open as (...a: unknown[]) => unknown)(...args)
    }) as typeof fs.openSync)
    try {
      expect(() => sleep_claim(file)).toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(fs.existsSync(file)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(record)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a forward wall-clock step does not drop a live early voice draft', async () => {
  const { time_real } = await import('../shared/time')
  const { early_kept_ms } = await import('./voice_early')
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  try {
    const created = registry.create('Voice notes')
    if (created.kind !== 'created') throw new Error('expected a board')
    const opened = registry.board(created.session.id)
    if (opened.kind !== 'board') throw new Error('expected a board')
    const draft = '0190a0b0-0000-4000-8000-000000000001'
    const sound = new Uint8Array(
      Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)]),
    )
    expect(opened.board.early.put(draft, 0, sound)).toBe('kept')
    wall_ms += 2 * early_kept_ms
    expect(opened.board.early.hear(null, 0)?.id).toBe(draft)
  } finally {
    registry.destroy()
    Date.now = date_now
  }
})

test('a same-day voice save restores a recording whose day folder was lost', async () => {
  const fs = (await import('node:fs')).default
  const os = (await import('node:os')).default
  const path = (await import('node:path')).default
  const { createHash } = await import('node:crypto')
  const { VoiceKeep } = await import('./voice_keep')
  const { telemetry_day } = await import('./telemetry_store')
  const now = new Date(2026, 11, 17, 12).getTime()
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-voice-day-')))
  const recording = (marker: number) => {
    const audio = new Uint8Array(64).fill(marker)
    const sha256 = createHash('sha256').update(audio).digest('hex')
    return {
      session: '14e353d61400000b', request_id: `r-${marker}`, at_ms: now, audio,
      ref: {
        session: '14e353d61400000b', type: 'audio/webm' as const, seconds: 1, bytes: 64, sha256,
      },
    }
  }
  try {
    const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    const first = recording(1)
    expect(keep.keep(first)).toBe(true)
    await keep.settled()
    fs.rmSync(path.join(directory, telemetry_day(now)), { recursive: true, force: true })
    expect(keep.keep(recording(2))).toBe(true)
    await keep.settled()
    const file = path.join(directory, telemetry_day(now),
      `${first.request_id}-${first.ref.sha256}.webm`)
    expect(fs.existsSync(file)).toBe(true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
