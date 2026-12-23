// A board on loopback for tests/paired_open.e2e.ts, with a small board and one shaped like the
// person's large ones (real_board.ts). Its relay listener stands behind a handshake stand-in, so
// a phone pairs, meets this process and opens boards over its real WebRTC channels, as away.
// Prints one line of JSON once listening: the boards, the home address, the handshake address
// and a pairing code.
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID } from '@tldraw/tlschema'
import type { TLPage, TLRecord } from '@tldraw/tlschema'
import { png_encode } from '../../src/server/png_scale'
import { SqliteFeedStore } from '../../src/server/sqlite_feed'
import { BoardRegistry } from '../../src/server/board_registry'
import { index_key } from '../../src/server/canvas_records'
import { Devices } from '../../src/server/devices'
import { server_start, static_files_load } from '../../src/server/http'
import { agents_serve } from '../../src/server/http_agents'
import { rust_binary, rust_rtc } from './rtc_trial'
import { direct_peers } from '../../src/server/http_direct'
import { test_pair } from '../../src/server/own_https_fixture'
import { pairing_create } from '../../src/server/pairing'
import { scene_records } from '../../src/server/scene_records'
import { disk_open, envelope_encode, session_storage } from '../../src/server/storage'
import { machine_key } from '../../src/server/whiteboard_keys'
import { time_real } from '../../src/shared/time'
import { port_free } from '../board_child'
import { handshake_stand_in } from '../handshake_stand_in'
import { real_board_payload, real_pages } from './real_board'

// A board of one page and a line of text, `small-0-0`, to tap away to.
function small_payload(): string {
  const page = PageRecordType.createId('page')
  const records: TLRecord[] = [
    DocumentRecordType.create({ id: TLDOCUMENT_ID }),
    PageRecordType.create({ id: page, name: 'Page 1', index: index_key(0) as TLPage['index'] }),
  ]
  const [text] = scene_records([
    {
      type: 'text',
      id: 'small-0-0',
      parent: null,
      rotation: 0,
      opacity: 1,
      visible_when: [],
      on_tap: null,
      x: 40,
      y: 40,
      w: 215,
      text: 'Field notes 0',
      color: 'black',
      size: 'm',
      font: 'sans',
      align: 'start',
    },
  ])
  records.push({ ...text!, parentId: page } as TLRecord)
  return JSON.stringify({
    clock: 1,
    schema: createTLSchema().serialize(),
    documents: records.map((state) => ({ state, lastChangedClock: 1 })),
  })
}

// A live dashboard: a block whose words are the feed's, and one of a kind made after this app.
function dashboard_payload(): string {
  const small = JSON.parse(small_payload()) as { documents: { state: TLRecord }[] }
  const block = (id: string, y: number, widget: object) => {
    const [state] = scene_records([
      {
        type: 'geo', geo: 'rectangle', id, parent: null, rotation: 0, opacity: 1,
        visible_when: [], on_tap: null, x: 20, y, w: 330, h: 60, text: '', color: 'black',
        label_color: 'black', fill: 'none', dash: 'none', size: 's', font: 'sans',
        align: 'middle', vertical_align: 'middle',
      },
    ])
    const meta = { ...state!.meta, widget: { feed: 'paired', ...widget } }
    const parentId = PageRecordType.createId('page')
    return { state: { ...state!, meta, parentId }, lastChangedClock: 1 }
  }
  const counted = { kind: 'header', sql: `SELECT 'Count ' || n AS title FROM counts` }
  small.documents.push(
    block('count', 120, counted) as never,
    block('later', 220, { kind: 'orrery' }) as never,
  )
  return JSON.stringify(small)
}

const root = process.argv[2]!
mkdirSync(root, { mode: 0o700 })
const disk = disk_open(root)
const env = {
  disk,
  ...session_storage(root),
  time: time_real,
  id_create: () => randomBytes(8).toString('hex'),
}
const registry = BoardRegistry.open(env)
const boards: { id: string; name: string; pages: number; bytes: number }[] = []
for (const [name, pages, payload] of [
  ['small', 1, small_payload()],
  ['real', real_pages, real_board_payload('real')],
  ...(process.env.BOARD_DASHBOARD === '1' ? [['dashboard', 1, dashboard_payload()] as const] : []),
] as const) {
  const made = registry.create(name, 'paired-' + name)
  if (made.kind !== 'created') throw new Error(made.kind)
  const file = envelope_encode({ kind: 'board', label: '-', payload: Buffer.from(payload) })
  env.disk_board(made.session.id).write_atomic('board.snapshot', file)
  boards.push({ name, id: made.session.id, pages, bytes: payload.length })
}
async function image_file() {
  const name = boards.find((board) => board.name === 'small')!.id
  const loaded = registry.board(name)
  if (loaded.kind !== 'board') throw Error('Missing fixture')
  const rgba = new Uint8Array(1024 * 1024 * 4)
  let seed = 41
  for (let i = 0; i < rgba.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    rgba[i] = seed >>> 24
  }
  const bytes = png_encode({ width: 1024, height: 1024, rgba })
  const kept = await loaded.board.picture_put(bytes)
  if (typeof kept === 'string') throw Error(kept)
  return {
    hash: kept.hash, bytes: bytes.byteLength,
    path: '/api/picture?session=' + name + '&hash=' + kept.hash,
  }
}
const picture = process.env.BOARD_RTC_LOAD === '1' ? await image_file() : undefined
const devices = Devices.open(disk)
agents_serve(devices)
const adapter = process.env.BOARD_RTC ?? 'werift'
const trial = adapter.startsWith('rust')
const mode = adapter === 'rust-host' ? 'network' : 'loopback'
const native = () => rust_rtc(rust_binary, mode, adapter !== 'rust-parts')
direct_peers({ stun: [], ...(trial && { rtc: native }) })
if (trial) console.error('RTC peer ' + adapter + ' on ' + mode)
const common = {
  registry,
  feeds: new SqliteFeedStore(join(root, 'feeds')),
  machine_key: machine_key(disk),
  hostname: '127.0.0.1',
  port: 0,
  pairing: pairing_create('mac.local', 50041),
  tailnet_address: async () => null,
  static_files: static_files_load(process.cwd() + '/dist'),
  on_fatal: (e: Error) => {
    throw e
  },
}
const local = await server_start(common)
const port = await port_free()
const handshake = 'https://127.0.0.1:' + port
const relay_start = (static_files = common.static_files) =>
  server_start({
    ...common, static_files, handshake_origin: () => handshake, relay_origin: handshake,
  })
let relay = await relay_start()
// The same app as a newer build would be: its page names one more file.
function newer_files() {
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const files = new Map(common.static_files)
  const page = files.get('/index.html')!
  const html = text(page.bytes)
    .replace(' /assets/draw_page', ' /assets/newer.js /assets/draw_page')
    .replace('<title>', '<meta name="newer" content="yes"><title>')
  files.set('/index.html', { ...page, bytes: new TextEncoder().encode(html) })
  files.set('/assets/newer.js', { bytes: new Uint8Array(), type: 'text/javascript' })
  return files
}

const certificate = test_pair('localhost')
const front = () => handshake_stand_in(port, '127.0.0.1', certificate, relay.port!)
let fronted = front()
console.log(
  JSON.stringify({
    boards, picture, pid: process.pid,
    local: 'http://127.0.0.1:' + local.port,
    handshake,
    code: devices.code(),
  }),
)

// What home_open.e2e.ts does to the computer, said on this process's input, each answered by
// a line: it turns its devices away, the way to it goes and comes back, or it takes a newer build.
const done: Record<string, () => void | Promise<void>> = {
  unpair: () => devices.forget_all(),
  away: () => fronted.stop(),
  back: () => void (fronted = front()),
  newer: async () => {
    fronted.stop()
    relay = await relay_start(newer_files())
    fronted = front()
  },
}
for await (const line of console) {
  const word = line.trim()
  if (done[word] === undefined) continue
  await done[word]()
  console.log(JSON.stringify({ done: word }))
}
