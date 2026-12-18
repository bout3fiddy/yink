// Canvas.tla AckedKept on a real disk, and what it costs a person. A pen pushes 30 times a
// second for 10 s on a board of 5,000 shapes while the Mac's stage watches; then the board
// stops as a crash would, with no save on the way down, and opens again.
//
// The board has one thread, so a push waits behind the pushes and timers before it. Their
// work is timed for real and laid on the pushes' schedule, on the board's virtual clock: the
// run takes the board's own work, not 10 s. The spread is printed on every run. Run this file
// on the same machine before and after a change to the board to compare, no browser needed.
import { afterAll, expect, test } from 'bun:test'
import * as sync_core from '@tldraw/sync-core'
import type { WebSocketMinimal } from '@tldraw/sync-core'
import {
  createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID,
  type TLPage, type TLRecord,
} from '@tldraw/tlschema'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Role } from '../shared/constants'
import { Prng } from '../simulation/prng'
import { globals_install, microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { disk_open, envelope_encode } from './storage'

const shapes_count = 5_000
// Pages push about once a second today: none shares presence (no user is set), so the
// library runs solo. 30 a second is its rate once one does, the most a pen ever pushes.
const pushes_per_second = 30
const pushes_count = pushes_per_second * 10
// A stroke a second: a new shape, then 29 pushes as it grows.
const stroke_pushes = 30
// A push's wait, from reaching the board to its answer, 99 times in 100. Ink shows on the
// pen before it is pushed and the pen never waits for an answer, so the wait is what a
// stroke gains on its way to the Mac's stage and every other page. The library already holds
// what it sends for up to a frame at 60 Hz (16.7 ms); half of that, one frame at 120 Hz,
// stays within the jitter of the network a stroke crosses, and at 30 pushes a second leaves
// the board's thread three quarters free even if every push took that long.
const push_wait_ms_p99_max = 8
// The longest wait: a push behind the copy of the whole room kept for 1.13.0, made once in
// 5 s while a pen draws. Before this stage that save held a push 19.5 ms on the swarm's
// machine; made from the board file it also reads every row. Three frames at 60 Hz keeps it
// one hitch in a moving stroke, well short of the tenth of a second a pause shows from.
const push_wait_ms_max = 50
// The library sends the answers it held one frame later.
const answers_held_ms = 17

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-push-'))
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }))

function shape(id: string, w: number): TLRecord {
  return {
    id, typeName: 'shape', type: 'geo', x: w * 3, y: w * 7, rotation: 0, index: 'a1',
    parentId: 'page:page', isLocked: false, opacity: 1, meta: {},
    props: {
      w, h: 100, geo: 'rectangle', color: 'black', labelColor: 'black', fill: 'none',
      dash: 'draw', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      growY: 0, url: '', scale: 1, flipX: false, flipY: false,
      richText: { type: 'doc', content: [] },
    },
  } as unknown as TLRecord
}

// A board as an earlier release left it, through the names every test seeds by.
function board_seed(): void {
  const disk = disk_open(directory)
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const id = PageRecordType.createId('page')
  const page = PageRecordType.create({ id, name: 'Page 1', index: 'a1' as TLPage['index'] })
  const records: TLRecord[] = [DocumentRecordType.create({ id: TLDOCUMENT_ID }), page]
  for (let index = 0; index < shapes_count; index += 1) {
    records.push(shape(`shape:seed${index}`, 100 + (index % 50)))
  }
  const documents = records.map((state) => ({ state, lastChangedClock: 1 }))
  const schema = createTLSchema().serialize()
  const payload = Buffer.from(JSON.stringify({ clock: 1, schema, documents }))
  disk.write_atomic('board.snapshot', envelope_encode({ kind: 'board', label: '-', payload }))
}

// A page's end of the board's socket. It keeps how the board answered each push.
function page_socket(answers: string[]): WebSocketMinimal {
  return {
    readyState: 1,
    send(data: string) {
      const message = JSON.parse(data)
      for (const item of message.type === 'data' ? message.data : [message]) {
        if (item.type !== 'push_result') continue
        answers.push(typeof item.action === 'string' ? item.action : 'rebase')
      }
    },
    close() {},
  }
}

function page_connect(board: Board, id: string, role: Role, socket: WebSocketMinimal): void {
  expect(board.session_open(id, role, socket)).toBe(true)
  const schema = createTLSchema().serialize()
  // The library's own version, as the page sends it. It is left out of the published types.
  const library = sync_core as unknown as { getTlsyncProtocolVersion(): number }
  const protocolVersion = library.getTlsyncProtocolVersion()
  const connect = { type: 'connect', connectRequestId: id, lastServerClock: 0, protocolVersion }
  board.session_message(id, socket, JSON.stringify({ ...connect, schema }))
}

function push(index: number): string {
  const id = `shape:ink${Math.floor(index / stroke_pushes)}`
  const w = 100 + (index % stroke_pushes)
  const grow = ['patch', { props: ['patch', { w: ['put', w] }] }]
  const op = index % stroke_pushes === 0 ? ['put', shape(id, w)] : grow
  return JSON.stringify({ type: 'push', clientClock: index + 1, diff: { [id]: op } })
}

type Run = { waits_ms: number[]; timer_ms_max: number; answers: string[]; kept: boolean }

async function pushes_run(): Promise<Run> {
  board_seed()
  const time = new VirtualTime()
  const restore = globals_install(time, new Prng(1))
  try {
    const board = Board.open({ time, disk: disk_open(directory) })
    const answers: string[] = []
    const pen = page_socket(answers)
    page_connect(board, 'pen', 'draw', pen)
    page_connect(board, 'stage', 'stage', page_socket([]))
    // When the board's thread is next free, on the pushes' schedule.
    let free_ms = 0
    let timer_ms_max = 0
    const timers_run = (until_ms: number) => {
      for (;;) {
        const started = performance.now()
        if (!time.run_next_elapsed(until_ms)) return
        const spent_ms = performance.now() - started
        timer_ms_max = Math.max(timer_ms_max, spent_ms)
        free_ms = Math.max(free_ms, time.elapsed_ms()) + spent_ms
      }
    }
    const waits_ms: number[] = []
    for (let index = 0; index < pushes_count; index += 1) {
      const at_ms = Math.floor((index * 1000) / pushes_per_second)
      timers_run(at_ms)
      const started = performance.now()
      board.session_message('pen', pen, push(index))
      await microtasks_drain()
      free_ms = Math.max(free_ms, at_ms) + performance.now() - started
      waits_ms.push(free_ms - at_ms)
    }
    timers_run(time.elapsed_ms() + answers_held_ms)
    const hash = board.document_state().hash
    board.destroy()
    const reopened = Board.open({ time, disk: disk_open(directory) })
    const kept = reopened.document_state().hash === hash
    reopened.destroy()
    return { waits_ms, timer_ms_max, answers, kept }
  } finally {
    restore()
  }
}

let run: Promise<Run> | undefined
const pushed = () => (run ??= pushes_run())

test('a 5,000-shape board stopped mid-stroke keeps every push it answered', async () => {
  const { answers, kept } = await pushed()
  expect(answers).toEqual(Array<string>(pushes_count).fill('commit'))
  expect(kept).toBe(true)
}, 60_000)

test('a pen pushing 30 times a second on 5,000 shapes waits within the bound', async () => {
  const { waits_ms, timer_ms_max } = await pushed()
  const sorted = [...waits_ms].sort((a, b) => a - b)
  const at = (share: number) => sorted[Math.ceil(share * sorted.length) - 1]!
  const p99_ms = at(0.99)
  const shown = [at(0.5), p99_ms, at(1)].map((ms) => ms.toFixed(2))
  console.log(`canvas push wait, ${shapes_count} shapes: p50 ${shown[0]} ms, p99 ${shown[1]}` +
    ` ms, max ${shown[2]} ms; longest board timer ${timer_ms_max.toFixed(2)} ms`)
  expect(p99_ms).toBeLessThanOrEqual(push_wait_ms_p99_max)
  expect(at(1)).toBeLessThanOrEqual(push_wait_ms_max)
}, 60_000)
