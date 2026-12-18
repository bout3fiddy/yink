// Room.tla, at the observable boundary of a board and its routes. Every room input (a socket
// push, a sweep, or the result of an outside read) is decided in one synchronous step on that
// step's state; nothing is checked before an await and acted on after it.
//
// Interface for the CODE role:
// - `Board.picture_put(bytes, page)` runs synchronously (no Promise, no `room.updateStore`):
//   checks the page limit, sweeps unshown pictures via `storage.transaction` when at board
//   capacity, stores the picture file and writes its asset record via `storage.transaction`.
// - `Board.video_record_put(video: CanvasVideo)` runs synchronously (no Promise, no
//   `room.updateStore`): checks the open board, rechecks `videos.kept(video)` and container
//   playability, and writes the video asset record via `storage.transaction`.
// - Async `Board.video_show` and `Board.pictures_sweep` (async) are removed. `video_show_route`
//   in `http_canvas_video.ts` reads the MP4/MOV header outside the board under `body_wait`,
//   rechecks `body_revoked(request)` and `registry.board_open(session) === board`, and calls
//   `board.video_record_put({ ...video, ...size })` synchronously.
// - `picture_put_route` in `http_picture.ts` calls synchronous `lookup.board.picture_put` after
//   `body_read`.

import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import type { RoomSnapshot } from '@tldraw/sync-core'
import { createTLSchema, PageRecordType, type TLPage } from '@tldraw/tlschema'
import { geo_record, guest_lee, guest_sam } from '../../tests/fixtures/canvas_rules_table'
import { png_make, red } from '../../tests/picture_file'
import {
  picture_asset,
  picture_asset_id,
  pictures_count_max,
  pictures_page_max,
} from '../shared/board_picture'
import { canvas_video_asset_id, type CanvasVideo } from '../shared/canvas_video'
import { video_unsent_ms_max, type VideoKept } from '../shared/chat_video'
import { guest_shapes_max, shape_is_guest, type GuestStamp } from '../shared/multiplayer'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { pictures_on_page, png_measure, sha256 } from './board_pictures'
import { board_idle_close_ms, BoardRegistry } from './board_registry'
import { video_admit } from './board_videos'
import { grant_open } from './grant'
import { socket_minimal } from './http'
import { body_admit } from './http_body'
import { video_show_route } from './http_canvas_video'
import { picture_put_route } from './http_picture'
import { envelope_decode, envelope_encode } from './storage'

const schema = createTLSchema()
const serialized_schema = schema.serialize()
const page_id = PageRecordType.createId('page')
const other_page_id = PageRecordType.createId('other')

type RoomBoard = Board & {
  video_record_put?: (video: CanvasVideo) => CanvasVideo | 'not_kept' | 'not_playable'
}

const is_thenable = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  'then' in value &&
  typeof (value as { then?: unknown }).then === 'function'

const picture = (shade: number) =>
  png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function mp4_box(type: string, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}

function mp4_sample(width = 640, height = 360, seed = 7): Buffer {
  const tkhd = Buffer.alloc(84)
  const matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]
  matrix.forEach((value, n) => tkhd.writeInt32BE(value, 40 + 4 * n))
  tkhd.writeUInt32BE(width * 65536, 76)
  tkhd.writeUInt32BE(height * 65536, 80)
  return Buffer.concat([
    mp4_box('ftyp', Buffer.from('isom\0\0\0\0isomiso2', 'latin1')),
    mp4_box('mdat', Buffer.alloc(256, seed)),
    mp4_box('moov', mp4_box('mvhd', Buffer.alloc(100)), mp4_box('trak', mp4_box('tkhd', tkhd))),
  ])
}

function image_shape(id: string, asset_id: string, parent: string) {
  return {
    id,
    typeName: 'shape' as const,
    type: 'image' as const,
    parentId: parent,
    index: 'a1' as const,
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      assetId: asset_id,
      w: 3,
      h: 2,
      playing: true,
      url: '',
      crop: null,
      flipX: false,
      flipY: false,
      altText: '',
    },
  }
}

function video_shape(id: string, asset_id: string) {
  return {
    id,
    typeName: 'shape' as const,
    type: 'video' as const,
    parentId: page_id,
    index: 'a2' as const,
    x: 10,
    y: 10,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      assetId: asset_id,
      w: 640,
      h: 360,
      time: 0,
      playing: false,
      url: '',
      autoplay: false,
      altText: '',
    },
  }
}

type SyncPeer = {
  readonly sent: string[]
  push(diff: Record<string, unknown>): void
  close(): void
}

function peer_open(
  board: Board,
  sid: string,
  role: 'draw' | 'stage' = 'draw',
  guest: GuestStamp | null = null,
): SyncPeer {
  const sent: string[] = []
  const raw = {
    readyState: WebSocket.OPEN as number,
    send: (msg: string) => {
      sent.push(msg)
    },
    close() {
      this.readyState = WebSocket.CLOSED
    },
  }
  const page = socket_minimal(raw)
  expect(board.session_open(sid, role, page, guest)).toBe(true)
  board.session_message(
    sid,
    page,
    JSON.stringify({
      type: 'connect',
      connectRequestId: sid,
      lastServerClock: 0,
      protocolVersion: 8,
      schema: serialized_schema,
    }),
  )
  let clock = 0
  return {
    sent,
    push(diff) {
      clock += 1
      board.session_message(sid, page, JSON.stringify({ type: 'push', clientClock: clock, diff }))
      expect(raw.readyState).toBe(WebSocket.OPEN)
    },
    close() {
      board.session_close(sid, page)
    },
  }
}

const registries: BoardRegistry[] = []

afterEach(() => {
  for (const registry of registries.splice(0)) registry.destroy()
})

function open_board(name = 'Room') {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create(name)
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const lookup = () => {
    const found = registry.board(session)
    if (found.kind !== 'board') throw new Error(found.kind)
    return found.board
  }
  return { time, env, registry, session, disk: () => env.disks.get(session)!, board: lookup }
}

async function video_keep(
  board: Board,
  bytes: Uint8Array,
  type: VideoKept['type'] = 'video/mp4',
): Promise<VideoKept> {
  const hash = sha(bytes)
  const release = video_admit(board.session, board.videos, bytes.byteLength)
  if (typeof release === 'string') throw new Error(release)
  try {
    const upload = await board.videos.upload()
    await upload.write(bytes)
    await board.videos.keep(upload, hash)
  } finally {
    release()
  }
  return { type, bytes: bytes.byteLength, sha256: hash }
}

function json_request(url: string, body: object): Request {
  const text = JSON.stringify(body)
  return new Request(url, {
    method: 'POST',
    body: text,
    headers: {
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(text)}`,
    },
  })
}

// Seed a board with `pictures_count_max` kept pictures: `pictures_page_max - 1` shown on
// `page:page`, one more (`hash_63`) kept unshown ready to be placed, and the rest unshown so
// the next new picture_put must sweep.
function seed_full_pictures_board() {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  const made = registry.create('Pictures Full')
  if (made.kind !== 'created') throw new Error(made.kind)
  const session = made.session.id
  const disk = env.disks.get(session)!
  const decoded = envelope_decode(disk.read('board.snapshot')!, 'board')
  if (!decoded.ok) throw new Error(decoded.reason)
  const snapshot = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as RoomSnapshot
  const other_page = PageRecordType.create({
    id: other_page_id as TLPage['id'],
    name: 'Page 2',
    index: 'a2' as TLPage['index'],
  })
  snapshot.documents.push({ state: other_page, lastChangedClock: 0 })

  const hashes: string[] = []
  for (let i = 0; i < pictures_count_max; i += 1) {
    const png = picture(i)
    const size = png_measure(png)!
    const hash = sha256(png)
    hashes.push(hash)
    disk.picture_write(hash, png)
    const asset = picture_asset(session, { hash, ...size, bytes: png.byteLength })
    snapshot.documents.push({ state: asset as never, lastChangedClock: 0 })
    const parent = i < pictures_page_max - 1 ? page_id : other_page_id
    const shape = image_shape(`shape:p-${i}`, picture_asset_id(hash), parent)
    snapshot.documents.push({ state: shape as never, lastChangedClock: 0 })
  }
  const payload = new TextEncoder().encode(JSON.stringify(snapshot))
  disk.write_atomic('board.snapshot', envelope_encode({ kind: 'board', label: '-', payload }))

  const found = registry.board(session)
  if (found.kind !== 'board') throw new Error(found.kind)
  const board = found.board
  const owner = peer_open(board, 'pic-owner')
  const removals: Record<string, unknown> = {}
  for (let i = pictures_page_max - 1; i < pictures_count_max; i += 1) {
    removals[`shape:p-${i}`] = ['remove']
  }
  owner.push(removals)
  return { registry, session, board, owner, hash_63: hashes[pictures_page_max - 1]! }
}

function split_json_request(url: string, body_value: object) {
  const body = JSON.stringify(body_value)
  const split = Math.floor(body.length / 2)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode(body.slice(0, split)))
      started.resolve()
      await release.promise
      controller.enqueue(new TextEncoder().encode(body.slice(split)))
      controller.close()
    },
  })
  const request = new Request(url, {
    method: 'POST',
    body: stream,
    headers: {
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(body)}`,
    },
  })
  return { request, started: started.promise, release: () => release.resolve() }
}

test('a picture put while another lands on the same page never passes the page limit', async () => {
  const { board, owner, hash_63 } = seed_full_pictures_board()
  expect(pictures_on_page(board.shapes(), page_id).size).toBe(pictures_page_max - 1)
  expect(board.picture_kept(hash_63)).toBe(true)

  const png_new = picture(pictures_count_max + 5)
  const putting = board.picture_put(png_new, page_id)
  // Another page lands picture #64 on the same page while the sweep would have awaited.
  const shape_63 = image_shape('shape:pic-63', picture_asset_id(hash_63), page_id)
  owner.push({ 'shape:pic-63': ['put', shape_63] })
  const kept = await putting
  if (typeof kept !== 'string') {
    const shape_new = image_shape('shape:pic-new', picture_asset_id(kept.hash), page_id)
    owner.push({ 'shape:pic-new': ['put', shape_new] })
  }

  const shown = pictures_on_page(board.shapes(), page_id)
  expect(shown.size).toBeLessThanOrEqual(pictures_page_max)
  for (const hash of shown) expect(board.picture_kept(hash)).toBe(true)

  // Reverse order across an HTTP body read: the 64th picture lands while the body streams in,
  // so picture_put_route sees the full page synchronously and refuses the 65th.
  const second = seed_full_pictures_board()
  const png_late = picture(pictures_count_max + 9)
  const url = `http://127.0.0.1/api/picture?session=${second.session}`
  const split = split_json_request(url, { png: png_late.toString('base64'), page: page_id })
  const pending = picture_put_route(split.request, second.registry, second.session)
  await split.started
  const late_63 = image_shape('shape:pic-63', picture_asset_id(second.hash_63), page_id)
  second.owner.push({ 'shape:pic-63': ['put', late_63] })
  split.release()
  const response = await pending
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ code: 'page_pictures_full' })
  expect(second.board.picture_info(sha256(png_late))).toBeNull()
  expect(second.board.picture_kept(second.hash_63)).toBe(true)
  expect(pictures_on_page(second.board.shapes(), page_id).size).toBe(pictures_page_max)
})

function gate_video_blob(disk: ReturnType<ReturnType<typeof open_board>['disk']>) {
  const real = disk.video_blob.bind(disk)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  disk.video_blob = async (hash) => {
    started.resolve()
    await release.promise
    return real(hash)
  }
  return { started: started.promise, release: () => release.resolve() }
}

// Wrap the video blob so `on_last_read` fires right as the final MP4 movie-box read resolves.
function wrap_last_header_read(
  disk: ReturnType<ReturnType<typeof open_board>['disk']>,
  on_last_read: () => void,
) {
  const real = disk.video_blob.bind(disk)
  disk.video_blob = async (hash) => {
    const blob = await real(hash)
    if (blob === null) return null
    let reads = 0
    return {
      size: blob.size,
      slice(start?: number, end?: number) {
        const part = blob.slice(start, end)
        return {
          async arrayBuffer() {
            const buf = await part.arrayBuffer()
            reads += 1
            // ftyp header, mdat header, moov header, moov body (4th read).
            if (reads === 4) on_last_read()
            return buf
          },
        } as Blob
      },
    } as Blob
  }
}

function after_microtasks(count: number, run: () => void): void {
  if (count === 0) return run()
  queueMicrotask(() => after_microtasks(count - 1, run))
}

// Pause on the first MP4 header read (after `videos.blob` has already returned the open blob).
function gate_header_read(disk: ReturnType<ReturnType<typeof open_board>['disk']>) {
  const real = disk.video_blob.bind(disk)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let gated = false
  disk.video_blob = async (hash) => {
    const blob = await real(hash)
    if (blob === null) return null
    return {
      size: blob.size,
      slice(start?: number, end?: number) {
        const part = blob.slice(start, end)
        return {
          async arrayBuffer() {
            if (!gated) {
              gated = true
              started.resolve()
              await release.promise
            }
            return part.arrayBuffer()
          },
        } as Blob
      },
    } as Blob
  }
  return { started: started.promise, release: () => release.resolve() }
}

async function verify_close_mid_header(mode: 'evict' | 'delete', seed: number) {
  const run = open_board(`Video ${mode}`)
  const disk = run.disk()
  const vid = await video_keep(run.board(), mp4_sample(640, 360, seed))
  const gate = gate_header_read(disk)
  const req = json_request(
    `http://127.0.0.1/api/whiteboard/video/show?session=${run.session}`,
    { video: vid },
  )
  const pending = video_show_route(req, run.registry, run.session)
  await gate.started
  if (mode === 'evict') {
    run.time.advance(board_idle_close_ms)
    expect(run.registry.boards_close_idle()).toEqual([])
  } else {
    expect(run.registry.remove(run.session)).toBe('removed')
  }
  expect(run.registry.board_open(run.session)).toBeNull()
  let writes = 0
  disk.on_write = () => {
    writes += 1
  }
  gate.release()
  const answer = await pending
  expect(answer.status).toBe(404)
  expect(writes).toBe(0)
  expect(run.registry.board_open(run.session)).toBeNull()
  if (mode === 'delete') expect(run.registry.find(run.session)).toBeNull()
  else expect(run.board().video_shown(vid.sha256)).toBeNull()
}

test('a video shown after its board closed writes nothing', async () => {
  await verify_close_mid_header('evict', 1)
  await verify_close_mid_header('delete', 2)

  // Eviction at every microtask boundary after the final MP4 header read resolves.
  for (let tick = 0; tick <= 5; tick += 1) {
    const run = open_board(`Video Tick ${tick}`)
    const disk = run.disk()
    const vid = await video_keep(run.board(), mp4_sample(640, 360, 10 + tick))
    const state = { closed: false, writes_after: 0, shown: null as VideoKept | null }
    disk.on_write = () => {
      if (state.closed) state.writes_after += 1
    }
    wrap_last_header_read(disk, () => {
      after_microtasks(tick, () => {
        state.shown = run.registry.board_open(run.session)?.video_shown(vid.sha256) ?? null
        run.time.advance(board_idle_close_ms)
        expect(run.registry.boards_close_idle()).toEqual([])
        state.closed = true
      })
    })
    const req = json_request(
      `http://127.0.0.1/api/whiteboard/video/show?session=${run.session}`,
      { video: vid },
    )
    const response = await video_show_route(req, run.registry, run.session)
    await microtasks_drain()
    expect(state.closed).toBe(true)
    expect(state.writes_after).toBe(0)
    expect([200, 404]).toContain(response.status)
    if (response.status === 404) {
      expect(state.shown).toBeNull()
      expect(run.registry.board_open(run.session)).toBeNull()
      expect(run.board().video_shown(vid.sha256)).toBeNull()
    } else {
      expect(state.shown).toEqual(vid)
    }
  }
})

test('a video swept while its header is read writes nothing and returns not_kept', async () => {
  const run = open_board('Video Sweep')
  const board = run.board()
  const disk = run.disk()
  const vid = await video_keep(board, mp4_sample(640, 360, 3))
  const gate = gate_header_read(disk)
  const req = json_request(
    `http://127.0.0.1/api/whiteboard/video/show?session=${run.session}`,
    { video: vid },
  )
  const pending = video_show_route(req, run.registry, run.session)
  await gate.started

  run.time.advance(2 * video_unsent_ms_max)
  expect(board.videos.sweep()).toBe(1)
  expect(board.videos.kept(vid)).toBe(false)
  let writes = 0
  disk.on_write = () => {
    writes += 1
  }
  gate.release()

  const response = await pending
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'unknown_video' })
  expect(writes).toBe(0)
  expect(board.video_shown(vid.sha256)).toBeNull()

  const watcher = peer_open(board, 'sweep-read', 'stage')
  expect(watcher.sent.join('').includes(canvas_video_asset_id(vid.sha256))).toBe(false)
})

test('a video show revoked mid-read writes nothing and returns 403', async () => {
  const run = open_board('Video Revoke')
  const board = run.board()
  const vid = await video_keep(board, mp4_sample(640, 360, 4))
  const gate = gate_video_blob(run.disk())
  const grant = grant_open({ kind: 'device', id: 'dev-1', time: run.time })
  const req = json_request(
    `http://127.0.0.1/api/whiteboard/video/show?session=${run.session}`,
    { video: vid },
  )
  body_admit(req, grant)

  let settled = false
  const pending = video_show_route(req, run.registry, run.session).then((res) => {
    settled = true
    return res
  })
  await gate.started
  let writes = 0
  run.disk().on_write = () => {
    writes += 1
  }
  grant.end()
  await microtasks_drain()
  const settled_before_read = settled
  gate.release()

  const response = await pending
  expect(settled_before_read).toBe(true)
  expect(response.status).toBe(403)
  expect(writes).toBe(0)
  expect(board.video_shown(vid.sha256)).toBeNull()
})

test('guest shapes stay within guest_shapes_max across batch pushes, deletes and peers', () => {
  const run = open_board('Guest Cap')
  const board = run.board()
  const owner = peer_open(board, 'cap-owner', 'draw', null)
  const sam = peer_open(board, 'cap-sam', 'draw', guest_sam)
  const lee = peer_open(board, 'cap-lee', 'draw', guest_lee)

  // A multi-shape batch well below the cap admits every shape in one synchronous push.
  const first_batch: Record<string, unknown> = {}
  for (let i = 0; i < 5; i += 1) {
    first_batch[`shape:g0-${i}`] = ['put', geo_record(`shape:g0-${i}`, `G${i}`, {}, i * 10)]
  }
  sam.push(first_batch)
  expect(board.shapes().filter(shape_is_guest)).toHaveLength(5)

  // Fill to guest_shapes_max - 2 and push a 5-shape batch: only 2 land, cap is never passed.
  const fill: Record<string, unknown> = {}
  for (let i = 5; i < guest_shapes_max - 2; i += 1) {
    fill[`shape:gf-${i}`] = ['put', geo_record(`shape:gf-${i}`, 'F', { guest: guest_sam })]
  }
  owner.push(fill)
  expect(board.shapes().filter(shape_is_guest)).toHaveLength(guest_shapes_max - 2)

  const cross: Record<string, unknown> = {}
  for (let i = 0; i < 5; i += 1) {
    cross[`shape:gx-${i}`] = ['put', geo_record(`shape:gx-${i}`, `X${i}`)]
  }
  sam.push(cross)
  expect(board.shapes().filter(shape_is_guest)).toHaveLength(guest_shapes_max)

  // At the cap, deleting 1 guest shape and creating 2 in one batch keeps total at the cap.
  sam.push({
    'shape:g0-0': ['remove'],
    'shape:gr-1': ['put', geo_record('shape:gr-1', 'R1')],
    'shape:gr-2': ['put', geo_record('shape:gr-2', 'R2')],
  })
  expect(board.shapes().filter(shape_is_guest)).toHaveLength(guest_shapes_max)

  // Two guests pushing right below the cap share one cap.
  owner.push({ 'shape:gf-5': ['remove'] })
  expect(board.shapes().filter(shape_is_guest)).toHaveLength(guest_shapes_max - 1)
  sam.push({
    'shape:gs-1': ['put', geo_record('shape:gs-1', 'S1')],
    'shape:gs-2': ['put', geo_record('shape:gs-2', 'S2')],
  })
  lee.push({
    'shape:gl-1': ['put', geo_record('shape:gl-1', 'L1')],
    'shape:gl-2': ['put', geo_record('shape:gl-2', 'L2')],
  })
  expect(board.shapes().filter(shape_is_guest)).toHaveLength(guest_shapes_max)
})

test('picture_put commits synchronously and broadcasts to connected pages', async () => {
  const run = open_board('Sync Picture')
  const board = run.board()
  await microtasks_drain()
  const stage = peer_open(board, 'pic-stage', 'stage')
  stage.sent.length = 0

  const png = picture(42)
  const pic_hash = sha256(png)
  const kept = board.picture_put(png, page_id)
  expect(is_thenable(kept)).toBe(false)
  expect(board.picture_kept(pic_hash)).toBe(true)
  expect(board.picture_info(pic_hash)).toMatchObject({ hash: pic_hash, width: 3, height: 2 })
  expect(await kept).toMatchObject({ hash: pic_hash, width: 3, height: 2 })

  const invalid = board.picture_put(Buffer.from('not a png'), page_id)
  expect(is_thenable(invalid)).toBe(false)
  expect(await invalid).toBe('not_png')

  await microtasks_drain()
  expect(stage.sent.some((msg) => msg.includes(picture_asset_id(pic_hash)))).toBe(true)

  const owner = peer_open(board, 'pic-sync-owner')
  owner.push({
    'shape:img-1': ['put', image_shape('shape:img-1', picture_asset_id(pic_hash), page_id)],
  })
  run.registry.close()
  const reopened = BoardRegistry.open(run.env)
  registries.push(reopened)
  const after = reopened.board(run.session)
  if (after.kind !== 'board') throw new Error(after.kind)
  expect(after.board.picture_kept(pic_hash)).toBe(true)
})

test('video_record_put commits synchronously, replaces video_show and broadcasts', async () => {
  const run = open_board('Sync Video')
  const board = run.board()
  await microtasks_drain()
  const stage = peer_open(board, 'vid-stage', 'stage')

  expect('video_show' in board).toBe(false)
  const put = (board as RoomBoard).video_record_put
  expect(typeof put).toBe('function')

  const vid = await video_keep(board, mp4_sample(640, 360, 9), 'video/mp4')
  const webm = await video_keep(
    board,
    Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 5)]),
    'video/webm',
  )
  stage.sent.length = 0
  const canvas_vid: CanvasVideo = { ...vid, width: 640, height: 360 }
  const shown = put!.call(board, canvas_vid)
  expect(is_thenable(shown)).toBe(false)
  expect(shown).toEqual(canvas_vid)
  expect(board.video_shown(vid.sha256)).toEqual(vid)

  expect(put!.call(board, canvas_vid)).toEqual(canvas_vid)
  expect(put!.call(board, { ...webm, width: 640, height: 360 })).toBe('not_playable')
  expect(board.video_shown(webm.sha256)).toBeNull()
  expect(
    put!.call(board, {
      type: 'video/mp4',
      bytes: 10,
      sha256: 'c'.repeat(64),
      width: 640,
      height: 360,
    }),
  ).toBe('not_kept')

  await microtasks_drain()
  expect(stage.sent.some((msg) => msg.includes(canvas_video_asset_id(vid.sha256)))).toBe(true)

  const owner = peer_open(board, 'vid-sync-owner')
  const placed = video_shape('shape:vid-1', canvas_video_asset_id(vid.sha256))
  owner.push({ 'shape:vid-1': ['put', placed] })
  run.registry.close()
  const reopened = BoardRegistry.open(run.env)
  registries.push(reopened)
  const after = reopened.board(run.session)
  if (after.kind !== 'board') throw new Error(after.kind)
  expect(after.board.video_shown(vid.sha256)).toEqual(vid)
})

test('a late video header cannot publish into a replacement room for the same board', async () => {
  const run = open_board()
  const board = run.board()
  const vid = await video_keep(board, mp4_sample())
  const gate = gate_header_read(run.disk())
  const req = json_request('http://127.0.0.1/api/whiteboard/video/show', { video: vid })
  const pending = video_show_route(req, run.registry, run.session)
  await gate.started
  run.time.advance(board_idle_close_ms)
  expect(run.registry.boards_close_idle()).toEqual([])
  const replacement = run.board()
  expect(replacement).not.toBe(board)
  expect(replacement.videos.kept(vid)).toBe(true)
  gate.release()
  expect((await pending).status).toBe(404)
  expect(replacement.video_shown(vid.sha256)).toBeNull()
})

test('a failed video read reports a sweep but propagates a fault on a kept file', async () => {
  const run = open_board()
  const board = run.board()
  const vid = await video_keep(board, mp4_sample())
  const request = () => json_request('http://127.0.0.1/api/whiteboard/video/show', { video: vid })
  const failed = new Error('read failed')
  run.disk().video_blob = async () => { throw failed }
  await expect(video_show_route(request(), run.registry, run.session)).rejects.toBe(failed)

  const gate = gate_video_blob(run.disk())
  const pending = video_show_route(request(), run.registry, run.session)
  await gate.started
  run.time.advance(2 * video_unsent_ms_max)
  expect(board.videos.sweep()).toBe(1)
  gate.release()
  const response = await pending
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'unknown_video' })
  expect(board.video_shown(vid.sha256)).toBeNull()
})
