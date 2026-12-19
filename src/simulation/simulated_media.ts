// Deterministic simulation of canvas media (videos and PDFs) and guest media routes.
// Drives the real Board, BoardVideos, sync authorizer, NativeScene, guest_route_allowed, and
// canvas_video_get_route from one seed, with disk faults, restarts, sweeps, and guest spoofing.

import type { WebSocketMinimal } from '@tldraw/sync-core'
import { createHash } from 'node:crypto'
import { createTLSchema } from 'tldraw'
import { Board } from '../server/board'
import { video_admit } from '../server/board_videos'
import { canvas_video_get_route } from '../server/http_canvas_video'
import { scene_request_parse } from '../server/native_scene_request'
import { path_pdf } from '../shared/artifact'
import { assert } from '../shared/assert'
import { canvas_video_asset_id, path_canvas_video } from '../shared/canvas_video'
import { video_unsent_ms_max } from '../shared/chat_video'
import { guest_route_allowed, shape_is_guest } from '../shared/multiplayer'
import type { Prng } from './prng'
import { SimulatedCrash, SimulatedDisk } from './simulated_disk'
import { VirtualTime } from './virtual_time'

const media_session = 'a1b2c3d4e5f60001'
const other_session = 'a1b2c3d4e5f60002'
const guest_identity = { id: '0123456789abcdef', name: 'Guest' } as const
const serialized_schema = createTLSchema().serialize()

type MediaFixture = {
  readonly mp4: Buffer
  readonly vid_hash: string
  readonly asset_id: string
  readonly pdf: Buffer
  readonly pdf_hash: string
  readonly video_url: URL
  readonly pdf_url: URL
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function mp4_make(seed: number): Buffer {
  const ftyp = Buffer.from([
    0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d,
  ])
  const payload = Buffer.alloc(32, seed & 0xff)
  payload.writeUInt32BE(seed >>> 0, 0)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + payload.length)
  head.write('mdat', 4, 'latin1')
  return Buffer.concat([ftyp, head, payload])
}

function fixture_make(prng: Prng): MediaFixture {
  const seed = prng.between(1, 0x7fff_fffe)
  const mp4 = mp4_make(seed)
  const vid_hash = sha256(mp4)
  const pdf = Buffer.from(`%PDF-1.7\n%media-${seed}\n%%EOF`, 'latin1')
  const pdf_hash = sha256(pdf)
  const video_url = new URL(
    `http://127.0.0.1${path_canvas_video}?session=${media_session}&hash=${vid_hash}`,
  )
  const pdf_url = new URL(
    `http://127.0.0.1${path_pdf}?session=${media_session}&hash=${pdf_hash}`,
  )
  return {
    mp4,
    vid_hash,
    asset_id: canvas_video_asset_id(vid_hash),
    pdf,
    pdf_hash,
    video_url,
    pdf_url,
  }
}

function allowlist_check(fixture: MediaFixture): void {
  const other_video = new URL(
    `http://127.0.0.1${path_canvas_video}?session=${other_session}&hash=${fixture.vid_hash}`,
  )
  const other_pdf = new URL(
    `http://127.0.0.1${path_pdf}?session=${other_session}&hash=${fixture.pdf_hash}`,
  )
  assert(guest_route_allowed('GET', fixture.video_url, media_session), 'guest GET video allowed')
  assert(guest_route_allowed('GET', fixture.pdf_url, media_session), 'guest GET pdf allowed')
  assert(!guest_route_allowed('GET', other_video, media_session), 'other board video refused')
  assert(!guest_route_allowed('GET', other_pdf, media_session), 'other board pdf refused')
  assert(!guest_route_allowed('POST', fixture.video_url, media_session), 'guest POST video refused')
  assert(!guest_route_allowed('POST', fixture.pdf_url, media_session), 'guest POST pdf refused')
}

async function file_keep(board: Board, bytes: Buffer, hash: string): Promise<void> {
  const release = video_admit(media_session, board.videos, bytes.length)
  assert(typeof release === 'function', 'simulated media upload gets room')
  try {
    const upload = await board.videos.upload()
    await upload.write(new Uint8Array(bytes))
    await board.videos.keep(upload, hash)
  } finally {
    release()
  }
}

async function media_seed(board: Board, fixture: MediaFixture): Promise<void> {
  if (board.videos.kept_named(fixture.vid_hash) === null) {
    await file_keep(board, fixture.mp4, fixture.vid_hash)
  }
  if (board.video_shown(fixture.vid_hash) === null) {
    const put = board.video_record_put({
      type: 'video/mp4',
      bytes: fixture.mp4.length,
      sha256: fixture.vid_hash,
      width: 320,
      height: 240,
    })
    assert(typeof put === 'object', 'video asset is written to the board')
  }
  if (board.videos.pdf(fixture.pdf_hash) === null) {
    await file_keep(board, fixture.pdf, fixture.pdf_hash)
  }
}

function video_shape_record(id: string, asset_id: string, index: string) {
  return {
    id,
    typeName: 'shape',
    type: 'video',
    parentId: 'page:page',
    index,
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      assetId: asset_id,
      w: 320,
      h: 240,
      time: 0,
      playing: false,
      autoplay: false,
      url: '',
      altText: '',
    },
  }
}

function pdf_shape_record(id: string, hash: string, bytes: number, index: string) {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    parentId: 'page:page',
    index,
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: { pdf: hash, filename: 'Doc.pdf', bytes },
    props: {
      w: 120, h: 80, geo: 'rectangle', color: 'black', labelColor: 'black', fill: 'none',
      dash: 'draw', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      growY: 0, url: '', scale: 1, flipX: false, flipY: false,
      richText: { type: 'doc', content: [] },
    },
  }
}

function guest_spoof_push(board: Board, fixture: MediaFixture): void {
  const socket: WebSocketMinimal = { readyState: 1, send() {}, close() {} }
  assert(board.session_open('guest-media', 'draw', socket, guest_identity), 'guest opens socket')
  const connect = {
    type: 'connect',
    connectRequestId: 'guest-media',
    lastServerClock: 0,
    protocolVersion: 8,
    schema: serialized_schema,
  }
  board.session_message('guest-media', socket, JSON.stringify(connect))
  const diff = {
    'shape:guest_vid': ['put', video_shape_record('shape:guest_vid', fixture.asset_id, 'a1')],
    'shape:guest_pdf': [
      'put',
      pdf_shape_record('shape:guest_pdf', fixture.pdf_hash, fixture.pdf.length, 'a2'),
    ],
  }
  const push = JSON.stringify({ type: 'push', clientClock: 1, diff })
  board.session_message('guest-media', socket, push)
  board.session_close('guest-media', socket)
  assert(board.shapes().filter(shape_is_guest).length === 2, 'guest spoof shapes were stamped')
}

function owner_shape_toggle(
  board: Board,
  kind: 'video' | 'pdf',
  fixture: MediaFixture,
  seq: number,
  want_present: boolean,
  allow_unavailable = false,
): void {
  const read = board.native.scene_read()
  const existing = board.shapes().find((shape) => {
    if (shape_is_guest(shape)) return false
    const rec = shape as {
      type?: unknown
      props?: { assetId?: unknown }
      meta?: { pdf?: unknown }
    }
    if (kind === 'video') return rec.type === 'video' && rec.props?.assetId === fixture.asset_id
    return rec.type === 'geo' && rec.meta?.pdf === fixture.pdf_hash
  })
  if (want_present && existing !== undefined) return
  if (!want_present && existing === undefined) return
  const add =
    kind === 'video'
      ? video_shape_record(`shape:new-v${seq}`, fixture.asset_id, 'a3')
      : pdf_shape_record(`shape:new-p${seq}`, fixture.pdf_hash, fixture.pdf.length, 'a4')
  const drop = existing ? [{ id: existing.id, base_hash: read.hashes[existing.id] }] : []
  const body = want_present
    ? { adds: [add], updates: [], deletes: [] }
    : { adds: [], updates: [], deletes: drop }
  const parsed = scene_request_parse(JSON.parse(JSON.stringify(body)))
  assert(parsed.ok, 'owner media edit is valid')
  const outcome = board.native.edit(
    {
      request_id: `media-${String(seq).padStart(6, '0')}`,
      base_sequence: read.base_sequence,
      request: parsed.request,
    },
    () => true,
  )
  assert(
    outcome.kind === 'written' || (allow_unavailable && outcome.kind === 'unavailable'),
    `owner media edit wrote (${outcome.kind})`,
  )
}

async function media_routes_check(board: Board, fixture: MediaFixture): Promise<void> {
  const shapes = board.shapes()
  const owner_vid = shapes.some((shape) => {
    if (shape_is_guest(shape)) return false
    const typed = shape as { type?: unknown; props?: { assetId?: unknown } }
    return typed.type === 'video' && typed.props?.assetId === fixture.asset_id
  })
  const owner_pdf = shapes.some((shape) => {
    if (shape_is_guest(shape)) return false
    const typed = shape as { type?: unknown; meta?: { pdf?: unknown } }
    return typed.type === 'geo' && typed.meta?.pdf === fixture.pdf_hash
  })

  const vid_req = new Request(fixture.video_url)
  const vid_res = await canvas_video_get_route(board, vid_req, fixture.video_url)
  if (!owner_vid || board.video_shown(fixture.vid_hash) === null) {
    assert(vid_res.status === 404, 'unshown or guest-only video is never served')
  } else {
    assert(vid_res.status === 200, 'shown video is served')
    assert(Buffer.from(await vid_res.arrayBuffer()).equals(fixture.mp4), 'video bytes match')
    const part_req = new Request(fixture.video_url, { headers: { range: 'bytes=0-3' } })
    const part = await canvas_video_get_route(board, part_req, fixture.video_url)
    assert(part.status === 206, 'shown video serves byte range')
    const chunk = Buffer.from(await part.arrayBuffer())
    assert(chunk.equals(fixture.mp4.subarray(0, 4)), 'range bytes match')
  }

  const pdf_req = new Request(fixture.pdf_url)
  const pdf_res = await canvas_video_get_route(board, pdf_req, fixture.pdf_url)
  if (!owner_pdf || board.videos.pdf(fixture.pdf_hash) === null) {
    assert(pdf_res.status === 404, 'unshown or guest-only pdf is never served')
  } else {
    assert(pdf_res.status === 200, 'shown pdf is served')
    assert(pdf_res.headers.get('content-disposition') === 'attachment', 'pdf is an attachment')
    assert(Buffer.from(await pdf_res.arrayBuffer()).equals(fixture.pdf), 'pdf bytes match')
  }
}

export async function media_simulate(prng: Prng, trace: (event: string) => void): Promise<void> {
  const time = new VirtualTime()
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000011', '0000000000000012')
  const fixture = fixture_make(prng)
  allowlist_check(fixture)

  let board = Board.open({ time, disk, session: media_session })
  let seq = 0
  const reopen = () => {
    board.destroy()
    disk.revive()
    board = Board.open({ time, disk, session: media_session })
  }
  try {
    await media_seed(board, fixture)
    await media_routes_check(board, fixture)
    guest_spoof_push(board, fixture)
    await media_routes_check(board, fixture)

    for (let step = 0; step < 3; step += 1) {
      const roll = prng.below(4)
      trace(`media step ${step} ${roll}`)
      if (roll === 0 || roll === 1) {
        await media_seed(board, fixture)
        const fault = prng.chance(0.35)
        if (fault) {
          disk.dies_on_fault = prng.chance(0.5)
          disk.write_fault_armed = true
        }
        const kind = roll === 0 ? 'video' : 'pdf'
        try {
          owner_shape_toggle(board, kind, fixture, ++seq, prng.chance(0.6), fault)
        } catch (error) {
          if (!(error instanceof SimulatedCrash)) throw error
          reopen()
        }
        if (disk.dead) reopen()
        disk.write_fault_armed = false
      } else if (roll === 2) {
        time.advance(video_unsent_ms_max + 1)
        board.videos.sweep()
      } else {
        await media_seed(board, fixture)
      }
      await media_routes_check(board, fixture)
    }

    // Faults stopped: shown media survives restart and sweep, and deleting shapes stops serving.
    await media_seed(board, fixture)
    owner_shape_toggle(board, 'video', fixture, ++seq, true)
    owner_shape_toggle(board, 'pdf', fixture, ++seq, true)
    reopen()
    time.advance(video_unsent_ms_max + 1)
    board.videos.sweep()
    await media_routes_check(board, fixture)

    owner_shape_toggle(board, 'video', fixture, ++seq, false)
    owner_shape_toggle(board, 'pdf', fixture, ++seq, false)
    assert(board.video_shown(fixture.vid_hash) !== null, 'video asset stays until sweep')
    assert(board.videos.pdf(fixture.pdf_hash) !== null, 'pdf file stays until sweep')
    await media_routes_check(board, fixture)
  } finally {
    board.destroy()
  }
}
