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
import type { BoardFile } from './board_file'
import { disk_open, envelope_encode } from './storage'

const shapes_count = 5_000
// Pages push about once a second today: none shares presence (no user is set), so the
// library runs solo. 30 a second is its rate once one does, the most a pen ever pushes.
const pushes_per_second = 30
const pushes_count = pushes_per_second * 10
// A stroke a second: a new shape, then 29 pushes as it grows.
const stroke_pushes = 30
// Even when the disk takes most of a frame, keep the ordinary work outside COMMIT
// within 1 ms (3% of the board's thread at 30 pushes a second).
const push_work_ms_p50_max = 1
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
// The compatibility copy syncs the file, directory and stamp and may checkpoint.
// Keep its original three-sync budget. Charge every NORMAL commit in full.
const copy_write_ms_max = 3 * push_wait_ms_p99_max / 2
const runs_max = 5
// The library sends the answers it held one frame later.
const answers_held_ms = 17

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-push-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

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
function board_seed(): string {
  const directory = fs.mkdtempSync(path.join(root, 'run-'))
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
  return directory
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

// Linux counts the nanoseconds this thread was runnable but waiting for a CPU.
// Elsewhere we can only see if the process was preempted during this very interval.
// A sample taken just before or after it can miss the preemption entirely.
const schedstat = '/proc/thread-self/schedstat'
const has_schedstat = fs.existsSync(schedstat)

function scheduler() {
  if (!has_schedstat) return process.resourceUsage().involuntaryContextSwitches
  return Number(fs.readFileSync(schedstat, 'utf8').split(' ')[1]) / 1e6
}

function start() {
  return { cpu: process.cpuUsage(), counter: scheduler(), wall_ms: performance.now() }
}

function elapsed(since: ReturnType<typeof start>) {
  const wall_ms = performance.now() - since.wall_ms
  const delta = scheduler() - since.counter
  // Process CPU includes other threads. The board can spend at most the wall interval
  // on this thread. Count even the CPU used during the write.
  const { user, system } = process.cpuUsage(since.cpu)
  const cpu_ms = Math.min(wall_ms, (user + system) / 1000)
  // A process switch could involve a different thread. Only on a switch, allow
  // at most one frame of this interval's wall time beyond CPU. A sleep or blocked
  // write can overlap a switch too. The raw median and CPU bounds get no allowance.
  const allowance_ms = delta > 0 ? Math.min(push_wait_ms_p99_max, wall_ms - cpu_ms) : 0
  const waiting_ms = has_schedstat ? delta : allowance_ms
  return { wall_ms, board_ms: Math.max(0, wall_ms - waiting_ms), cpu_ms }
}

type Duration = ReturnType<typeof elapsed>

function measure(samples: Duration[], work: () => void) {
  const since = start()
  work()
  samples.push(elapsed(since))
}

type Turn = {
  at_ms: number
  kind: 'push' | 'timer'
  spent: Duration
  copy?: Duration
}

// Replay the same turns on one thread. A push waits behind every earlier push and timer.
// Cap the copy write after removing its CPU queue time so no delay is subtracted twice.
function schedule(turns: Turn[], clock: 'wall_ms' | 'board_ms' | 'cpu_ms') {
  let free_ms = 0
  const waits_ms: number[] = []
  for (const { at_ms, kind, spent, copy } of turns) {
    const excess_ms = Math.max(0, (copy?.board_ms ?? 0) - copy_write_ms_max)
    // The fallback can attribute a switch elsewhere in the timer to the copy.
    // Never deduct any CPU when combining the two adjustments.
    const adjusted_ms = Math.max(spent.cpu_ms, spent.board_ms - excess_ms)
    const cost_ms = clock === 'board_ms' ? adjusted_ms : spent[clock]
    free_ms = Math.max(free_ms, at_ms) + cost_ms
    if (kind === 'push') waits_ms.push(free_ms - at_ms)
  }
  expect(waits_ms).toHaveLength(pushes_count)
  return spread(waits_ms)
}

async function pushes_run() {
  const directory = board_seed()
  const time = new VirtualTime()
  const restore = globals_install(time, new Prng(1))
  try {
    const disk = disk_open(directory)
    const active = disk.board_active
    let file: BoardFile | undefined
    disk.board_active = (open) => (file = active(open))
    const board = Board.open({ time, disk })
    const answers: string[] = []
    const pen = page_socket(answers)
    page_connect(board, 'pen', 'draw', pen)
    page_connect(board, 'stage', 'stage', page_socket([]))
    const db = file!['db']!
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
    expect(db.prepare('PRAGMA synchronous').get()?.synchronous).toBe(2) // FULL
    const exec = db.exec.bind(db)
    const commits: Duration[] = []
    db.exec = (sql) => sql === 'COMMIT' ? measure(commits, () => exec(sql)) : exec(sql)
    const write = disk.write_atomic
    const copies: Duration[] = []
    disk.write_atomic = (name, bytes, approval) => {
      if (name !== 'board.snapshot') return write(name, bytes, approval)
      measure(copies, () => write(name, bytes, approval))
    }
    const turns: Turn[] = []
    const work_ms: number[] = []
    const wake_ms: number[] = []
    let timer_ms_max = 0
    const timers_run = (until_ms: number) => {
      for (;;) {
        const before = copies.length
        const since = start()
        if (!time.run_next_elapsed(until_ms)) return
        const spent = elapsed(since)
        timer_ms_max = Math.max(timer_ms_max, spent.wall_ms)
        turns.push({ at_ms: time.elapsed_ms(), kind: 'timer', spent, copy: copies[before] })
      }
    }
    for (let index = 0; index < pushes_count; index += 1) {
      const at_ms = Math.floor((index * 1000) / pushes_per_second)
      timers_run(at_ms)
      const since = start()
      board.session_message('pen', pen, push(index))
      // Include sync-core's queued notification. Check the answer before the event loop.
      await Promise.resolve()
      const spent = elapsed(since)
      expect(commits.length).toBe(index + 1)
      expect(answers.length).toBe(index + 1)
      work_ms.push(spent.wall_ms - commits[index]!.wall_ms)
      turns.push({ at_ms, kind: 'push', spent })
      // This drain uses a real setImmediate. Time that turn separately. A short
      // Atomics.wait before the push never visits the event loop or sees its delays.
      const before = performance.now()
      await microtasks_drain()
      wake_ms.push(performance.now() - before)
    }
    timers_run(time.elapsed_ms() + answers_held_ms)
    const hash = board.document_state().hash
    board.destroy()
    const reopened = Board.open({ time, disk: disk_open(directory) })
    const kept = reopened.document_state().hash === hash
    reopened.destroy()
    expect(copies).toHaveLength(1)
    return { turns, work_ms, commits, copies, wake_ms, timer_ms_max, answers, kept }
  } finally {
    restore()
  }
}

let run: ReturnType<typeof pushes_run> | undefined
const pushed = () => (run ??= pushes_run())

test('a 5,000-shape board stopped mid-stroke keeps every push it answered', async () => {
  const { answers, kept } = await pushed()
  expect(answers).toEqual(Array<string>(pushes_count).fill('commit'))
  expect(kept).toBe(true)
}, 60_000)

function spread(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (share: number) => sorted[Math.ceil(share * sorted.length) - 1]!
  const p50 = at(0.5)
  const p99 = at(0.99)
  const max = at(1)
  const text = `p50 ${p50.toFixed(2)} ms, p99 ${p99.toFixed(2)} ms, max ${max.toFixed(2)} ms`
  return { p50, p99, max, text }
}

type Run = Awaited<ReturnType<typeof pushes_run>>

// Each figure beside its bound.
function figures(run: Run): [number, number][] {
  const copy_ms = run.copies[0]!.wall_ms
  const commits = spread(run.commits.map(commit => commit.wall_ms))
  const work = spread(run.work_ms)
  const cpu = schedule(run.turns, 'cpu_ms')
  const wake = spread(run.wake_ms)
  const wait = schedule(run.turns, 'board_ms')
  const actual = schedule(run.turns, 'wall_ms')
  const pushes = run.turns.filter(t => t.kind === 'push').map(t => t.spent)
  const gap = spread(pushes.map(t => t.wall_ms - t.cpu_ms))
  const excluded = pushes.map(t => t.wall_ms - t.board_ms)
  console.log(`canvas push wait, ${shapes_count} shapes: ${actual.text}` +
    `; longest board timer ${run.timer_ms_max.toFixed(2)} ms`)
  console.log(`SQLite COMMIT: ${commits.text}; copy write ${copy_ms.toFixed(2)} ms`)
  console.log(`canvas work outside COMMIT: ${work.text}`)
  console.log(`canvas push CPU: ${cpu.text}`)
  console.log(`canvas push wall less process CPU: ${gap.text}`)
  console.log(`canvas setImmediate after answer: ${wake.text}`)
  const clock = has_schedstat ? 'CPU queue' : `involuntary switch, ≤ ${push_wait_ms_p99_max} ms`
  const count = excluded.filter(ms => ms > 0).length
  console.log(`canvas excluded (${clock}), ${count}/${pushes_count}: ${spread(excluded).text}`)
  console.log(`canvas push wait (${clock}, copy write ≤ ${copy_write_ms_max} ms): ${wait.text}`)
  return [
    [work.p50, push_work_ms_p50_max],
    [cpu.p99, push_wait_ms_p99_max],
    [cpu.max, push_wait_ms_max],
    [wait.p99, push_wait_ms_p99_max],
    [wait.max, push_wait_ms_max],
  ]
}

// Other work on the machine can hold a run up, never speed it up: after a miss, measure again.
// A board that is too slow misses its bound every time.
test('a pen pushing 30 times a second on 5,000 shapes waits within the bound', async () => {
  let measured = figures(await pushed())
  const is_missed = () => measured.some(([ms, ms_max]) => ms > ms_max)
  for (let runs = 1; runs < runs_max && is_missed(); runs += 1) {
    measured = figures(await pushes_run())
  }
  for (const [ms, ms_max] of measured) expect(ms).toBeLessThanOrEqual(ms_max)
}, 60_000)
