// Requests.tla, at BoardEvents' existing boundary. queue, stream_send, ack and
// takes_heard stay synchronous. Publish only after one board.sqlite transaction.
// SimulatedDisk.on_write observes a completed commit, even if it replaced two names.
// Disk.read still returns the complete envelope. A successful commit need not read it.
//
// The board file keeps events(id, position, entry) in position order. Removing a
// request must not rewrite its neighbours. Count real row changes and WAL bytes here,
// excluding the 1.13.0 mirrors, which still have to contain the entire journal.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqlite_open, type Sqlite } from '../runtime/sqlite'
import { ask_kept } from '../shared/board_asks'
import { take_text } from '../shared/take'
import { events_count_max, type BoardEvent } from '../shared/whiteboard'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { BoardEvents } from './board_events'
import { journal_save } from './approval_journal'
import { board_file_name } from './board_file'
import { voice_decode } from './crop_images'
import { disk_open, envelope_encode, type Disk } from './storage'

const hash = 'a'.repeat(16)
const id = (n: number) => n.toString(16).padStart(36, '0')
const request = (n: number) => ({
  request_id: `00000000-${n.toString(16).padStart(4, '0')}-7000-8000-000000000000`,
  text: `Request ${n}`,
})
const incoming = events_count_max
const rotate = (journal: BoardEvents) =>
  journal.queue('sketch_notify', hash, 1000, id(incoming), request(incoming))

// Seed in one write. The oldest request is still open, so the second one goes.
function full(disk: Disk) {
  const events = Array.from({ length: events_count_max }, (_, n): BoardEvent => ({
    id: id(n), kind: 'sketch_notify', sketch_hash: hash, created_at_ms: n, ...request(n),
    ...(n === 1
      ? { state: 'updated', message: 'Done', answer_seq: 1, checked_at_ms: 99 }
      : { state: 'queued', unpolled: true }),
  }))
  const payload = new TextEncoder().encode(JSON.stringify({
    events, retired_through_ms: -1, answers_count: 1, changes_count: 100,
  }))
  disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
  return BoardEvents.open(disk)
}

function on_disk(run: (root: string, disk: Disk, journal: BoardEvents, db: Sqlite) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'))
  const disk = disk_open(root)
  disk.board_active!(true)
  try {
    const journal = full(disk)
    const db = sqlite_open(path.join(root, board_file_name))
    try {
      run(root, disk, journal, db)
    } finally {
      db.close()
    }
  } finally {
    disk.board_active!(false)
    fs.rmSync(root, { recursive: true })
  }
}

function rotated(journal: BoardEvents, before: readonly BoardEvent[]) {
  const { events, changes_count, answers_count } = journal.chat()
  expect(events.slice(0, -1)).toEqual(before.filter((_, n) => n !== 1))
  expect(events.at(-1)).toMatchObject({ id: id(incoming), ...request(incoming), unpolled: true })
  expect([changes_count, answers_count]).toEqual([101, 1])
  expect(journal.asks_kept()).toEqual([ask_kept(before[1]!)])
  expect(journal.replay('sketch_notify', hash, request(1))).toBe('expired')
  expect(journal.replay('sketch_notify', hash, request(incoming))).toEqual(events.at(-1)!)
}

test('a refused rotation leaves the ask only in its request, in memory and on disk', () => {
  on_disk((root, disk, journal, db) => {
    const before = journal.chat()
    const bytes = disk.read('events.state')
    let wakes = 0
    journal.watch(() => wakes++)
    db.exec(`CREATE TRIGGER refuse AFTER INSERT ON events WHEN NEW.id = '${id(incoming)}'
             BEGIN SELECT RAISE(ABORT, 'rotation refused'); END`)
    expect(() => rotate(journal)).toThrow('rotation refused')
    expect(wakes).toBe(0)
    for (const current of [journal, BoardEvents.open(disk_open(root))]) {
      expect(current.chat()).toEqual(before)
      expect(current.asks_kept()).toEqual([])
      expect(current.replay('sketch_notify', hash, request(incoming))).toBeNull()
    }
    expect(disk.read('events.state')).toEqual(bytes)
    expect(disk.read('asks.state')).toBeNull()
    expect(fs.existsSync(path.join(root, 'asks.state'))).toBe(false)
    db.exec('DROP TRIGGER refuse')
    expect(rotate(journal)).toMatchObject({ id: id(incoming) })
    expect(wakes).toBe(1)
    rotated(journal, before.events)
    rotated(BoardEvents.open(disk_open(root)), before.events)
  })
})

test('a refused rotation with a busy old journal leaves the ask in only one place', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-busy-'))
  try {
    const disk = disk_open(root)
    disk.board_active!(true)
    const journal = full(disk)

    // The 1.13 path after a first guest approval: events.state is the legacy SQLite
    // mirror of the same bytes that board.sqlite has already imported.
    const envelope = disk.read('events.state')!
    disk.board_active!(false)
    const events_state = path.join(root, 'events.state')
    const staging = events_state + '.tmp'
    journal_save(staging, envelope, true)
    fs.renameSync(staging, events_state)
    const mirror = sqlite_open(events_state)
    mirror.exec('BEGIN IMMEDIATE')

    disk.board_active!(true)
    try {
      expect(() => rotate(journal)).toThrow()
    } finally {
      disk.board_active!(false)
      mirror.exec('ROLLBACK')
      mirror.close()
    }

    const reopened = BoardEvents.open(disk_open(root))
    const still_in_events = reopened.chat().events.some((event) => event.id === id(1))
    const already_kept = reopened.asks_kept().some((ask) => ask.id === id(1))

    expect({ still_in_events, already_kept }).toEqual({
      still_in_events: true,
      already_kept: false,
    })
    expect(fs.existsSync(path.join(root, 'asks.state'))).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a crash at the first commit of a rotation keeps the ask with the new receipt', () => {
  const disk = new SimulatedDisk()
  const journal = full(disk)
  const before = journal.chat().events
  let committed = false
  disk.on_write = () => {
    committed = true
    throw new SimulatedCrash()
  }
  expect(() => rotate(journal)).toThrow()
  expect(committed).toBe(true)
  disk.on_write = () => {}
  const reopened = BoardEvents.open(disk)
  const retry = request(incoming)
  expect(reopened.replay('sketch_notify', hash, retry)).toMatchObject({ id: id(incoming) })
  expect(reopened.queue('sketch_notify', hash, 1001, id(incoming + 1), retry))
    .toEqual(reopened.latest()!)
  rotated(reopened, before)
})

test('rotation writes only the outgoing and incoming event rows and mirrors both files', () => {
  on_disk((root, disk, journal, db) => {
    const before = journal.chat().events
    db.exec(`
      CREATE TABLE touched (id TEXT);
      CREATE TRIGGER added AFTER INSERT ON events BEGIN INSERT INTO touched VALUES(NEW.id); END;
      CREATE TRIGGER gone AFTER DELETE ON events BEGIN INSERT INTO touched VALUES(OLD.id); END;
      CREATE TRIGGER edited AFTER UPDATE ON events BEGIN INSERT INTO touched VALUES(NEW.id); END;
    `)
    expect(rotate(journal)).toMatchObject({ id: id(incoming) })
    rotated(BoardEvents.open(disk_open(root)), before)
    for (const name of ['events.state', 'asks.state'] as const) {
      expect(fs.readFileSync(path.join(root, name)).equals(disk.read(name)!)).toBe(true)
    }
    const touched = db.prepare('SELECT id FROM touched ORDER BY id').all()
    expect(touched).toHaveLength(2)
    expect(touched).toEqual([{ id: id(1) }, { id: id(incoming) }])
  })
})

test('exposure, ACK and take words write bounded bytes beside a waiting recording', () => {
  on_disk((root, disk, journal, db) => {
    const session = 'default'
    const sound = Buffer.alloc(192 * 1024, 7)
    sound.set([0x1a, 0x45, 0xdf, 0xa3])
    const audio = sound.toString('base64')
    const voice = voice_decode({ session, type: 'audio/webm', seconds: 40, audio }, session)!
    const text = take_text(request(0).request_id)
    const sent = journal.queue('sketch_notify', voice.ref.sha256.slice(0, 16), 1000, id(incoming),
      { ...request(incoming), text, include_sketch: false, voice: voice.ref },
      { revision_sent: 0, png: voice.png })
    expect(sent).toMatchObject({ id: id(incoming), unpolled: true })
    const wal = path.join(root, board_file_name + '-wal')
    const sizes: number[] = []
    let read_bytes = 0
    const read = disk.read.bind(disk)
    disk.read = (name) => {
      const bytes = read(name)
      if (name === 'events.state') read_bytes += bytes?.length ?? 0
      return bytes
    }
    function measure(commit: () => void) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      expect(fs.statSync(wal).size).toBe(0)
      commit()
      sizes.push(fs.statSync(wal).size)
    }
    const seen = new Set(journal.chat().events.slice(0, -1).map((e) => e.id))
    measure(() => {
      expect(journal.stream_send(seen, undefined, (event) => {
        expect(event.id).toBe(id(incoming))
        const saved = BoardEvents.open(disk_open(root))
        expect(saved.latest()?.unpolled).toBeUndefined()
        expect(saved.voice_audio(event.id)?.bytes.equals(sound)).toBe(true)
        return 1
      })).toBe(1)
    })
    measure(() => {
      expect(journal.ack(id(incoming), 'received')).toMatchObject({ state: 'received' })
    })
    measure(() => {
      expect(journal.takes_heard(id(incoming), 'This box')).toMatchObject({ heard: 'This box' })
    })
    const saved = BoardEvents.open(disk_open(root))
    expect(saved.latest()).toMatchObject({ state: 'received', heard: 'This box' })
    expect(saved.voice_audio(id(incoming))?.bytes.equals(sound)).toBe(true)
    expect(fs.readFileSync(path.join(root, 'events.state')).equals(read('events.state')!))
      .toBe(true)
    // Allow index, stamp and metadata pages as well as the small event. The unchanged
    // recording alone would cost 256 KiB. Count no reads by the independent openings.
    expect(Math.min(...sizes)).toBeGreaterThan(0)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(96 * 1024)
    expect(read_bytes).toBe(0)
  })
})
