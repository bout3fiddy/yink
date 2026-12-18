// Production listeners on loopback, sharing the same disposable boards. The paired page
// meets this process through the handshake stand-in, then uses its real WebRTC channels.
import { createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID } from '@tldraw/tlschema'
import type { TLPage, TLRecord } from '@tldraw/tlschema'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { BoardRegistry } from '../../src/server/board_registry'
import { index_key } from '../../src/server/canvas_records'
import { Devices } from '../../src/server/devices'
import { server_start, static_files_load } from '../../src/server/http'
import { agents_serve } from '../../src/server/http_agents'
import { direct_peers } from '../../src/server/http_direct'
import { test_pair } from '../../src/server/own_https_fixture'
import { pairing_create } from '../../src/server/pairing'
import { scene_records } from '../../src/server/scene_records'
import { disk_open, envelope_encode, session_storage } from '../../src/server/storage'
import { machine_key } from '../../src/server/whiteboard_keys'
import { time_real } from '../../src/shared/time'
import { port_free } from '../board_child'
import { handshake_stand_in } from '../handshake_stand_in'

function page_record(p: number) {
  return PageRecordType.create({
    id: PageRecordType.createId(p === 0 ? 'page' : String(p)),
    name: 'Page ' + (p + 1),
    index: index_key(p) as TLPage['index'],
  })
}

function snapshot(name: string, pages: number, labels: number) {
  const records: TLRecord[] = []
  for (let p = 0; p < pages; p++) {
    const { id } = page_record(p)
    records.push(page_record(p))
    // Keep the visible page identical to 'book'. Only the other nine carry long notes.
    const extra =
      name === 'archive' && p < pages - 1
        ? ' One morning the sun rose over the fields.'.repeat(40)
        : ''
    const shapes = scene_records(
      Array.from({ length: labels }, (_, i) => ({
        type: 'text',
        id: name + '-' + p + '-' + i,
        parent: null,
        rotation: 0,
        opacity: 1,
        visible_when: [],
        on_tap: null,
        x: (i % 10) * 240,
        y: Math.floor(i / 10) * 76,
        w: 215,
        text: 'Field notes ' + (p * labels + i) + extra,
        color: 'black',
        size: 'm',
        font: 'sans',
        align: 'start',
      })),
    )
    for (const shape of shapes) records.push({ ...shape, parentId: id } as TLRecord)
  }
  return envelope(records)
}

function envelope(records: TLRecord[]) {
  const payload = JSON.stringify({
    clock: 1,
    schema: createTLSchema().serialize(),
    documents: [DocumentRecordType.create({ id: TLDOCUMENT_ID }), ...records].map((state) => ({
      state,
      lastChangedClock: 1,
    })),
  })
  return envelope_encode({ kind: 'board', label: '-', payload: Buffer.from(payload) })
}

const root = process.argv[2]!
mkdirSync(root, { mode: 0o700 })
const disk = disk_open(root)
let idle_ms = 0
const env = {
  disk,
  ...session_storage(root),
  // The baseline measures board idleness by date. The new registry uses elapsed time.
  time: {
    ...time_real,
    now_ms: () => time_real.now_ms() + idle_ms,
    elapsed_ms: () => time_real.elapsed_ms() + idle_ms,
  },
  id_create: () => randomBytes(8).toString('hex'),
}
const registry = BoardRegistry.open(env)
const key = machine_key(disk)
const boards = []
for (const [name, pages, labels] of [
  ['small', 1, 8],
  ['dense', 1, 720],
  ['page', 1, 120],
  ['history', 1, 120],
  ['book', 10, 120],
  ['archive', 10, 120],
] as const) {
  const made = registry.create(name, 'latency-' + name)
  if (made.kind !== 'created') throw new Error(made.kind)
  const id = made.session.id
  env.disk_board(id).write_atomic('board.snapshot', snapshot(name, pages, labels))
  if (name === 'history') {
    const found = registry.board(id)
    if (found.kind !== 'board') throw new Error(found.kind)
    for (let i = 0; i < 60; i++) {
      const result = found.board.events.say(
        Bun.randomUUIDv7(),
        'Notes ' + i + ' ' + 'One morning the sun rose over the fields. '.repeat(84),
        Date.now(),
      )
      if (typeof result === 'string') throw new Error(result)
    }
  }
  boards.push({ name, id, pages, labels })
}

// Boards shaped like a person's own, only for the cases that ask for them: making their
// pictures takes a few seconds.
if (process.argv[3] === 'real') {
  // The gate copies the small host into older checkouts without this fixture.
  const { real_boards, real_records } = await import('./latency_real')
  for (const spec of real_boards) {
    const made = registry.create(spec.name, 'latency-' + spec.name)
    if (made.kind !== 'created') throw new Error(made.kind)
    const id = made.session.id
    const disk_board = env.disk_board(id)
    const bytes = envelope(real_records(id, disk_board, spec, page_record))
    disk_board.write_atomic('board.snapshot', bytes)
    const pages = spec.pages.length
    boards.push({ name: spec.name, id, pages, labels: spec.pages.at(-1)!, bytes: bytes.length })
  }
}
const devices = Devices.open(disk)
// The gate copies this fixture into main, where code requires the issue date.
// Stores with their own clock ignore the extra argument.
const pairing_codes: { code(now_ms: number): string } = devices
agents_serve(devices)
direct_peers({ stun: [] })
const common = {
  registry,
  machine_key: key,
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
const relay = await server_start({
  ...common,
  handshake_origin: () => handshake,
  relay_origin: handshake,
})
handshake_stand_in(port, '127.0.0.1', test_pair('localhost'), relay.port!)
console.log(
  JSON.stringify({
    boards,
    local: 'http://127.0.0.1:' + local.port,
    handshake,
    code: pairing_codes.code(time_real.now_ms()),
  }),
)

// Only the synthetic host receives this one-shot command from its parent.
// Advance the registry's clock after the last screen disconnects, and check
// that the same idle sweep used by a running board really closed Atlas.
if (process.argv[4] === 'reopen') {
  const { board_idle_close_ms } = await import('../../src/server/board_registry')
  const id = boards.find((board) => board.name === 'atlas')!.id
  process.stdin.once('data', async () => {
    const board = registry.board_open(id)
    if (!board) throw new Error('Atlas was not prepared')
    const until = performance.now() + 5000
    while (!board.idle() && performance.now() < until) await Bun.sleep(10)
    idle_ms += board_idle_close_ms
    const failures = registry.boards_close_idle()
    console.log(!registry.board_open(id) && !failures.length ? 'closed' : 'busy')
  })
}
