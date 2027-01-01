import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqlite_open } from '../runtime/sqlite'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { sketch_square } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { journal_read, journal_save } from './approval_journal'
import { Board } from './board'
import { BoardEvents } from './board_events'
import {
  board_file_held,
  board_file_name,
  board_file_open,
  board_file_version,
  type HeldName,
  type OldFiles,
} from './board_file'
import { BoardRegistry } from './board_registry'
import {
  disk_open,
  envelope_encode,
  event_journal_bytes_max,
  session_storage,
  StorageError,
} from './storage'

const text = new TextEncoder()
const kinds = { 'events.state': 'events', 'takes.state': 'takes', 'asks.state': 'asks' } as const
const kept = (name: HeldName, words: string) =>
  envelope_encode({ kind: kinds[name], label: '-', payload: text.encode(words) })
const first_line = (bytes: Uint8Array) => {
  const end = bytes.indexOf(10)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

function old_files(start: Partial<Record<HeldName, Uint8Array>> = {}) {
  const files = new Map(Object.entries(start) as [HeldName, Uint8Array][])
  const log = { reads: [] as string[], writes: [] as string[] }
  const refused = new Set<HeldName>()
  const old: OldFiles = {
    header: (name) => {
      const bytes = files.get(name)
      return bytes === undefined ? null : first_line(bytes)
    },
    read: (name) => {
      log.reads.push(name)
      return files.get(name)?.slice() ?? null
    },
    write: (name, bytes, approval) => {
      if (refused.has(name)) throw new StorageError(`${name} refused`)
      log.writes.push(approval ? `${name} approval` : name)
      files.set(name, bytes.slice())
    },
    restore: (name, bytes) => {
      if (bytes === null) files.delete(name)
      else files.set(name, bytes.slice())
    },
  }
  return { old, files, log, refused }
}

function directory_temporary(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `board-file-${name}-`))
}

const sha = (file: string) =>
  new Bun.CryptoHasher('sha256').update(fs.readFileSync(file)).digest('hex')

test('the board file holds a board’s events, takes and asks, and nothing else yet', () => {
  expect(board_file_name).toBe('board.sqlite')
  expect([...board_file_held]).toEqual(['events.state', 'takes.state', 'asks.state'])
})

test('with no board file, the old files are read as they are and nothing is written', () => {
  const directory = directory_temporary('read')
  try {
    const events = kept('events.state', '{"events":[]}')
    const { old, log } = old_files({ 'events.state': events })
    const file = board_file_open(directory, old)
    expect(file.read('events.state')).toEqual(events)
    expect(file.read('takes.state')).toBeNull()
    file.close()
    expect(fs.readdirSync(directory)).toEqual([])
    expect(log.writes).toEqual([])
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('the first write makes the board file from every old file; then only it is read', () => {
  const directory = directory_temporary('first')
  try {
    const events = kept('events.state', '{"events":[1]}')
    const asks = kept('asks.state', '[1]')
    const takes = kept('takes.state', '[2]')
    const { old, files, log } = old_files({ 'events.state': events, 'asks.state': asks })
    const file = board_file_open(directory, old)
    file.write('takes.state', takes)
    expect(file.read('takes.state')).toEqual(takes)
    file.close()

    expect(log.writes).toEqual(['takes.state'])
    expect(files.get('takes.state')).toEqual(takes)
    const board = path.join(directory, board_file_name)
    expect(fs.statSync(board).mode & 0o777).toBe(0o600)

    old.read = () => {
      throw new Error('an old file was read past its first line')
    }
    const again = board_file_open(directory, old)
    expect(again.read('events.state')).toEqual(events)
    expect(again.read('asks.state')).toEqual(asks)
    expect(again.read('takes.state')).toEqual(takes)
    again.write('events.state', kept('events.state', '{"events":[3]}'), true)
    again.close()
    expect(log.writes).toEqual(['takes.state', 'events.state approval'])

    const sql = sqlite_open(board)
    try {
      expect(sql.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    } finally {
      sql.close()
    }
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('writes in one transaction commit together or not at all, old files only after', () => {
  const directory = directory_temporary('together')
  try {
    const { old, files, log } = old_files()
    const file = board_file_open(directory, old)
    const [takes, asks] = [kept('takes.state', '[1]'), kept('asks.state', '[1]')]
    const stop = () =>
      file.transaction(() => {
        file.write('takes.state', takes)
        file.write('asks.state', asks)
        expect(file.read('takes.state')).toEqual(takes)
        throw new Error('stopped')
      })
    expect(stop).toThrow('stopped')
    expect(file.read('takes.state')).toBeNull()
    expect(file.read('asks.state')).toBeNull()
    expect(log.writes).toEqual([])

    const done = file.transaction(() => {
      file.transaction(() => file.write('asks.state', asks))
      file.write('takes.state', takes)
      expect(log.writes).toEqual([])
      return 'done'
    })
    expect(done).toBe('done')
    expect(log.writes).toEqual(['asks.state', 'takes.state'])
    expect([files.get('asks.state'), files.get('takes.state')]).toEqual([asks, takes])
    expect([file.read('asks.state'), file.read('takes.state')]).toEqual([asks, takes])
    file.close()
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('a write the old file refuses is in neither place, and the caller is told', () => {
  const directory = directory_temporary('refused')
  try {
    const { old, files, refused } = old_files()
    const before = kept('events.state', '{"events":[1]}')
    const file = board_file_open(directory, old)
    file.write('events.state', before)
    refused.add('events.state')
    expect(() => file.write('events.state', kept('events.state', '{"events":[2]}'))).toThrow(
      'events.state refused',
    )
    expect(file.read('events.state')).toEqual(before)
    expect(files.get('events.state')).toEqual(before)
    file.close()

    old.read = () => {
      throw new Error('a refused write left a stamp that names no old file')
    }
    const again = board_file_open(directory, old)
    expect(again.read('events.state')).toEqual(before)
    again.close()
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('old files another release wrote are read as they are, made whole by the next write', () => {
  const directory = directory_temporary('other')
  try {
    const { old, files, log } = old_files()
    const file = board_file_open(directory, old)
    const takes = kept('takes.state', '[1]')
    file.write('events.state', kept('events.state', '{"events":[1]}'))
    file.write('takes.state', takes)
    file.close()
    const board = path.join(directory, board_file_name)
    const made = sha(board)

    const theirs = kept('events.state', '{"events":[1,2]}')
    files.set('events.state', theirs)
    const opened = board_file_open(directory, old)
    expect(opened.read('events.state')).toEqual(theirs)
    expect(opened.read('takes.state')).toEqual(takes)
    opened.close()
    expect(sha(board)).toBe(made)

    const asks = kept('asks.state', '[3]')
    const writing = board_file_open(directory, old)
    writing.write('asks.state', asks)
    writing.close()
    expect(log.writes).toEqual(['events.state', 'takes.state', 'asks.state'])

    old.read = () => {
      throw new Error('the board file was not made whole from the old files')
    }
    const again = board_file_open(directory, old)
    expect(again.read('events.state')).toEqual(theirs)
    expect(again.read('takes.state')).toEqual(takes)
    expect(again.read('asks.state')).toEqual(asks)
    again.close()
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('a damaged board file, or one beside a linked companion, is damaged storage', () => {
  const directory = directory_temporary('damaged')
  try {
    const { old } = old_files()
    const board = path.join(directory, board_file_name)
    fs.writeFileSync(board, Buffer.alloc(8192, 'not a database '))
    expect(() => board_file_open(directory, old)).toThrow(StorageError)

    fs.rmSync(board)
    const file = board_file_open(directory, old)
    file.write('asks.state', kept('asks.state', '[1]'))
    file.close()
    const elsewhere = path.join(directory, 'elsewhere')
    fs.writeFileSync(elsewhere, '')
    fs.rmSync(`${board}-wal`, { force: true })
    fs.symlinkSync(elsewhere, `${board}-wal`)
    expect(() => board_file_open(directory, old)).toThrow(StorageError)
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

const hash = 'a'.repeat(16)
const answered = (n: number) => ({
  id: n.toString(16).padStart(36, '0'),
  kind: 'sketch_notify',
  state: 'updated',
  created_at_ms: n,
  sketch_hash: hash,
  text: 'Paint',
  message: 'Painted',
  request_id: `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
})
const working = { ...answered(2), state: 'working', message: 'On it' }
const legacy = { id: answered(3).id, kind: 'sketch_notify', state: 'queued', sketch_hash: hash,
  created_at_ms: 10 }
const counted = { events: [answered(1)], retired_through_ms: 0, answers_count: 0, changes_count: 1 }
const forms = {
  counted: { sqlite: false, journal: counted },
  protocol_3: {
    sqlite: false,
    journal: { events: [answered(1), working], retired_through_ms: -1 },
  },
  before_request_ids: { sqlite: false, journal: [legacy] },
  approved: { sqlite: true, journal: counted },
}
const now_ms = 1_800_000_000_000
const key = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`
const said = (directory: string) =>
  BoardEvents.open(disk_open(directory)).chat().messages.map((message) => message.text)

function events_seed(directory: string, form: keyof typeof forms): void {
  const { sqlite, journal } = forms[form]
  const bytes = envelope_encode({ kind: 'events', label: '-', payload: text.encode(
    JSON.stringify(journal)) })
  const file = path.join(directory, 'events.state')
  if (!sqlite) return fs.writeFileSync(file, bytes, { mode: 0o600 })
  journal_save(`${file}.tmp`, bytes, true)
  fs.renameSync(`${file}.tmp`, file)
}

function read_alone(directory: string) {
  const alone = directory_temporary('alone')
  try {
    fs.copyFileSync(path.join(directory, 'events.state'), path.join(alone, 'events.state'))
    return BoardEvents.open(disk_open(alone)).chat()
  } finally {
    fs.rmSync(alone, { recursive: true })
  }
}

test('every old form of a board’s requests opens the same with or without its board file', () => {
  for (const form of Object.keys(forms) as (keyof typeof forms)[]) {
    const directory = directory_temporary(form)
    try {
      events_seed(directory, form)
      const before = structuredClone(BoardEvents.open(disk_open(directory)).chat())
      const message = BoardEvents.open(disk_open(directory)).say(key(1), 'After', now_ms)
      expect(typeof message, form).toBe('object')
      expect(fs.existsSync(path.join(directory, board_file_name)), form).toBe(true)

      const after = BoardEvents.open(disk_open(directory)).chat()
      expect(after.events, form).toEqual(before.events)
      expect(after.messages.map((one) => one.text), form).toEqual(['After'])
      expect(read_alone(directory), form).toEqual(after)
    } finally {
      fs.rmSync(directory, { recursive: true })
    }
  }
})

test('what 1.13.0 writes after an upgrade is read on the next opening, and kept', () => {
  for (const form of ['counted', 'approved'] as const) {
    const directory = directory_temporary(`back-${form}`)
    try {
      events_seed(directory, form)
      BoardEvents.open(disk_open(directory)).say(key(1), 'Upgraded', now_ms)
      expect(fs.existsSync(path.join(directory, board_file_name)), form).toBe(true)

      const file = path.join(directory, 'events.state')
      const sqlite = forms[form].sqlite
      const theirs = new SimulatedDisk()
      const bytes = sqlite ? journal_read(file, event_journal_bytes_max) : fs.readFileSync(file)
      theirs.write_atomic('events.state', new Uint8Array(bytes))
      BoardEvents.open(theirs).say(key(2), 'Back', now_ms)
      const written = theirs.read('events.state')!
      if (sqlite) journal_save(file, written, false)
      else fs.writeFileSync(file, written)

      expect(said(directory), form).toEqual(['Upgraded', 'Back'])
      BoardEvents.open(disk_open(directory)).say(key(3), 'Again', now_ms)
      expect(said(directory), form).toEqual(['Upgraded', 'Back', 'Again'])
      expect(read_alone(directory).messages.map((one) => one.text), form).toEqual(
        ['Upgraded', 'Back', 'Again'],
      )
    } finally {
      fs.rmSync(directory, { recursive: true })
    }
  }
})

test('a board whose board file is damaged opens as damaged, and its neighbours open', () => {
  const root = directory_temporary('registry')
  try {
    const storage = session_storage(root)
    const time = new VirtualTime()
    const env = { time, disk: disk_open(root), ...storage, id_create: () => '1234567890abcdef' }
    const registry = BoardRegistry.open(env)
    const created = registry.create('Next')
    if (created.kind !== 'created') throw new Error('the board was not made')
    const id = created.session.id
    for (const one of ['default', id]) {
      const lookup = registry.board(one)
      if (lookup.kind !== 'board') throw new Error(`${one} did not open`)
      expect(typeof lookup.board.say('00000000-0000-7000-8000-000000000001', 'Kept')).toBe(
        'object',
      )
    }
    registry.close()

    const file = path.join(root, 'sessions', id, board_file_name)
    expect(fs.existsSync(file)).toBe(true)
    for (const suffix of ['-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
    fs.writeFileSync(file, Buffer.alloc(8192, 'not a database '))
    const reopened = BoardRegistry.open(env)
    expect(reopened.board(id).kind).toBe('damaged')
    const home = reopened.board('default')
    if (home.kind !== 'board') throw new Error('the neighbour did not open')
    expect(home.board.events.chat().messages.map((one) => one.text)).toEqual(['Kept'])
    reopened.close()
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

function headers_only(directory: string): OldFiles {
  const refuse = () => {
    throw new Error('only the first line of an old file may be read')
  }
  return {
    header: (name) => {
      const file = path.join(directory, name)
      return fs.existsSync(file) ? first_line(fs.readFileSync(file)) : null
    },
    read: refuse,
    write: refuse,
    restore: refuse,
  }
}

const node = Bun.which('node')
const node_sqlite = node !== null && Bun.spawnSync([node, '-e', "require('node:sqlite')"]).success

const both = test.skipIf(!node_sqlite)

both('Bun and Node take turns writing a board through its board file', async () => {
  const root = directory_temporary('node')
  try {
    BoardEvents.open(disk_open(root)).say(key(1), 'From Bun', now_ms)
    const source = path.join(root, 'write.ts')
    fs.writeFileSync(source, `
      import { BoardEvents } from '${import.meta.dir}/board_events'
      import { disk_open } from '${import.meta.dir}/storage'
      BoardEvents.open(disk_open(process.argv[2])).say('${key(2)}', 'From Node', ${now_ms})
    `)
    const built = await Bun.build({ entrypoints: [source], target: 'node' })
    expect(built.success).toBe(true)
    const script = path.join(root, 'write.mjs')
    await Bun.write(script, built.outputs[0]!)
    const run = Bun.spawnSync([node!, script, root])
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    expect(said(root)).toEqual(['From Bun', 'From Node'])

    const file = board_file_open(root, headers_only(root))
    const events = file.read('events.state')
    file.close()
    expect(Buffer.from(events!).includes(Buffer.from('From Node'))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a crash after the old write leaves the new receipt readable before reimport', () => {
  const directory = directory_temporary('mirror')
  try {
    const { old } = old_files()
    const file = board_file_open(directory, old)
    file.write('events.state', kept('events.state', JSON.stringify(counted)))
    const changed = kept('events.state', JSON.stringify({ ...counted, changes_count: 2 }))
    const write = old.write
    old.write = (...args) => {
      write(...args)
      throw Error('after rename')
    }
    expect(() => file.write('events.state', changed)).toThrow('after rename')
    expect(file.read('events.state')).toEqual(changed)
    file.close()

    old.write = write
    const recovering = board_file_open(directory, old)
    expect(recovering.read('events.state')).toEqual(changed)
    recovering.write('asks.state', kept('asks.state', '{"asks":[]}'))
    recovering.close()

    old.read = () => { throw Error('expected the reimported receipt') }
    const saved = board_file_open(directory, old)
    expect(saved.read('events.state')).toEqual(changed)
    saved.close()
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('a duplicate receipt rolls back every row before any old file is replaced', () => {
  const directory = directory_temporary('unique')
  try {
    const { old, log } = old_files()
    const file = board_file_open(directory, old)
    const before = kept('events.state', JSON.stringify(counted))
    file.write('events.state', before)
    const duplicate = { ...answered(2), request_id: answered(1).request_id }
    const payload = JSON.stringify({ ...counted, events: [answered(1), duplicate] })
    expect(() => file.transaction(() => {
      file.write('asks.state', kept('asks.state', '[1]'))
      file.write('events.state', kept('events.state', payload))
    })).toThrow()
    expect(log.writes).toEqual(['events.state'])
    file.close()

    old.read = () => { throw Error('a refused transaction changed a stamp') }
    const saved = board_file_open(directory, old)
    expect(saved.read('events.state')).toEqual(before)
    expect(saved.read('asks.state')).toBeNull()
    saved.close()
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('a refused second mirror in one transaction rolls back every earlier mirror too', () => {
  const directory = directory_temporary('pair-rollback')
  try {
    const { old, files, refused } = old_files()
    const file = board_file_open(directory, old)
    const before_asks = kept('asks.state', '[1]')
    const before_events = kept('events.state', JSON.stringify(counted))
    file.write('events.state', before_events)

    refused.add('takes.state')
    expect(() => file.transaction(() => {
      file.write('asks.state', before_asks)
      file.write('takes.state', kept('takes.state', '[1]'))
    })).toThrow('takes.state refused')
    expect(files.has('asks.state')).toBe(false)
    expect(files.has('takes.state')).toBe(false)
    expect(file.read('asks.state')).toBeNull()
    expect(file.read('takes.state')).toBeNull()

    refused.clear()
    file.write('asks.state', before_asks)
    refused.add('asks.state')
    const next_events = kept('events.state', JSON.stringify({ ...counted, changes_count: 2 }))
    expect(() => file.transaction(() => {
      file.write('events.state', next_events)
      file.write('asks.state', kept('asks.state', '[2]'))
    })).toThrow('asks.state refused')
    expect(files.get('events.state')).toEqual(before_events)
    expect(files.get('asks.state')).toEqual(before_asks)
    expect(file.read('events.state')).toEqual(before_events)
    expect(file.read('asks.state')).toEqual(before_asks)

    refused.clear()
    const write = old.write
    old.write = (name, bytes, approval) => {
      write(name, bytes, approval)
      if (name === 'asks.state') throw new StorageError('after rename')
    }
    expect(() => file.transaction(() => {
      file.write('asks.state', kept('asks.state', '[3]'))
      file.write('takes.state', kept('takes.state', '[3]'))
    })).toThrow('after rename')
    old.write = write
    expect(files.get('asks.state')).toEqual(before_asks)
    expect(files.has('takes.state')).toBe(false)
    file.close()

    old.read = () => { throw Error('a rolled-back pair left a stamp out of sync') }
    const reopened = board_file_open(directory, old)
    expect(reopened.read('events.state')).toEqual(before_events)
    expect(reopened.read('asks.state')).toEqual(before_asks)
    expect(reopened.read('takes.state')).toBeNull()
    reopened.close()
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('each board file companion marks a used root and leaves with the board', () => {
  const root = directory_temporary('cleanup')
  try {
    const sessions = session_storage(root)
    const unrelated = path.join(root, 'unrelated')
    fs.writeFileSync(unrelated, 'keep')
    for (const suffix of ['', '-wal', '-shm']) {
      const file = path.join(root, board_file_name + suffix)
      fs.symlinkSync(unrelated, file)
      expect(sessions.root_unused()).toBe(false)
      sessions.disk_remove('default')
      expect(sessions.root_unused()).toBe(true)
      expect(fs.readdirSync(root)).toEqual(['unrelated'])
      expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep')
    }
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('an unreadable asks file stays untouched and does not stop chat', () => {
  const root = directory_temporary('asks')
  try {
    const file = path.join(root, 'asks.state')
    fs.mkdirSync(file)
    const disk = disk_open(root)
    const message = BoardEvents.open(disk).say(key(1), 'Still here', now_ms)
    expect(typeof message).toBe('object')
    expect(said(root)).toEqual(['Still here'])
    expect(fs.readdirSync(file)).toEqual([])
    expect(() => disk.read('asks.state')).toThrow(StorageError)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('writing a take imports an old request without rewriting its envelope', () => {
  const root = directory_temporary('legacy')
  try {
    const bytes = kept('events.state', JSON.stringify([legacy], null, 2))
    const events = path.join(root, 'events.state')
    fs.writeFileSync(events, bytes, { mode: 0o600 })
    const before = BoardEvents.open(disk_open(root)).chat()
    disk_open(root).write_atomic('takes.state', kept('takes.state', '{"takes":[]}'))
    expect(fs.readFileSync(events)).toEqual(Buffer.from(bytes))
    const file = board_file_open(root, headers_only(root))
    expect(file.read('events.state')).toEqual(bytes)
    file.close()
    expect(BoardEvents.open(disk_open(root)).chat()).toEqual(before)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

const rebuild_v1_early_schema = `
  CREATE TABLE stamp (name TEXT PRIMARY KEY, header TEXT, bytes INTEGER NOT NULL);
  CREATE TABLE files (name TEXT PRIMARY KEY, bytes BLOB NOT NULL,
    CHECK(name IN ('takes.state', 'asks.state', 'events.state')));
  CREATE TABLE journal (id INTEGER PRIMARY KEY CHECK(id = 1), header BLOB, metadata TEXT);
  CREATE TABLE events (id TEXT PRIMARY KEY, position INTEGER NOT NULL, entry TEXT NOT NULL);
  CREATE UNIQUE INDEX receipt ON events(json_extract(entry, '$.request_id'));
  CREATE UNIQUE INDEX decision ON events(json_extract(entry, '$.approval.draft'));
  PRAGMA user_version=1;
`

function user_version_of(file: string): unknown {
  const db = sqlite_open(file)
  try {
    return db.prepare('PRAGMA user_version').get()?.user_version
  } finally {
    db.close()
  }
}

function seed_early_rebuild_board(directory: string, with_chat: boolean) {
  const sim = new SimulatedDisk()
  const seed = BoardEvents.open(sim)
  const queued = seed.queue(
    'sketch_notify', hash, 1, answered(1).id,
    { request_id: answered(1).request_id, text: 'Paint' },
    with_chat ? { revision_sent: 0, png: 'iVBORw0KGgo=' } : undefined,
  )
  expect(typeof queued).toBe('object')
  if (with_chat) expect(typeof seed.say(key(9), 'Hello', now_ms)).toBe('object')
  const expected = seed.chat()
  const bytes = sim.read('events.state')!
  const end = bytes.indexOf(10) + 1
  const header = bytes.subarray(0, end)
  const { events, ...rest } = JSON.parse(new TextDecoder().decode(bytes.subarray(end))) as {
    events: { id: string }[]
    [key: string]: unknown
  }
  fs.writeFileSync(path.join(directory, 'events.state'), bytes)

  const db = sqlite_open(path.join(directory, board_file_name))
  try {
    db.exec(rebuild_v1_early_schema)
    const stamp = db.prepare('INSERT INTO stamp VALUES(?, ?, ?)')
    stamp.run('events.state', first_line(bytes), bytes.length)
    stamp.run('takes.state', null, 0)
    stamp.run('asks.state', null, 0)
    db.prepare('INSERT INTO journal VALUES(1, ?, ?)').run(header, JSON.stringify(rest))
    const add = db.prepare('INSERT INTO events VALUES(?, ?, ?)')
    events.forEach((event, index) => add.run(event.id, index, JSON.stringify(event)))
  } finally {
    db.close()
  }
  return expected
}

test('a board written by the early rebuild layout opens with all requests and chat', () => {
  for (const with_chat of [false, true]) {
    const root = directory_temporary(with_chat ? 'v1-early-chat' : 'v1-early')
    try {
      const expected = seed_early_rebuild_board(root, with_chat)
      const opened = BoardEvents.open(disk_open(root))
      expect(opened.chat()).toEqual(expected)
      expect(user_version_of(path.join(root, board_file_name))).toBe(board_file_version)

      expect(typeof opened.say(key(5), 'After upgrade', now_ms)).toBe('object')
      const again = BoardEvents.open(disk_open(root)).chat()
      expect(again.events).toEqual(expected.events)
      expect(again.messages.map((one) => one.text)).toEqual(
        with_chat ? ['Hello', 'After upgrade'] : ['After upgrade'],
      )
    } finally {
      fs.rmSync(root, { recursive: true })
    }
  }
})

test('boards from split-journal, canvas and revision v1 rebuild layouts all open', () => {
  const root = directory_temporary('v1-layouts')
  const file = path.join(root, board_file_name)
  const rewind = (sql: string) => {
    const db = sqlite_open(file)
    try {
      db.exec(`PRAGMA wal_checkpoint(TRUNCATE); DROP TABLE canvas_receipts;
        ${sql} PRAGMA user_version=1;`)
    } finally {
      db.close()
    }
  }
  try {
    BoardEvents.open(disk_open(root)).say(key(1), 'First', now_ms)
    rewind('DROP TABLE revisions; DROP TABLE revision_meta;')
    expect(said(root)).toEqual(['First'])
    expect(user_version_of(file)).toBe(board_file_version)

    const time = new VirtualTime()
    Board.initialize_native(disk_open(root), '0000000000000001', '0000000000000002')
    const board = Board.open({ disk: disk_open(root), time })
    const edit = {
      base_sequence: 1,
      request_id: 'add-square',
      request: { adds: [sketch_square('shape:keep', 10) as never], updates: [], deletes: [] },
    }
    expect(board.native.edit(edit, () => true).kind).toBe('written')
    board.close()
    rewind(
      "DELETE FROM stamp WHERE name='native.journal';" +
      ' DROP TABLE revisions; DROP TABLE revision_meta;',
    )
    const from_canvas = Board.open({ disk: disk_open(root), time })
    expect(from_canvas.events.chat().messages.map((one) => one.text)).toEqual(['First'])
    expect(from_canvas.shapes()).toHaveLength(1)
    expect(from_canvas.native.revision).toBe(1)
    from_canvas.close()
    expect(user_version_of(file)).toBe(board_file_version)

    rewind('')
    const from_revisions = Board.open({ disk: disk_open(root), time })
    expect(from_revisions.events.chat().messages.map((one) => one.text)).toEqual(['First'])
    expect(from_revisions.shapes()).toHaveLength(1)
    expect(from_revisions.native.revision).toBe(1)
    from_revisions.close()
    expect(user_version_of(file)).toBe(board_file_version)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a board file from a newer or unknown layout is refused without touching it', () => {
  const next_ver = board_file_version + 1
  const crops_ddl =
    'CREATE TABLE event_crops (name TEXT PRIMARY KEY,' +
    ' position INTEGER NOT NULL, body TEXT NOT NULL);'
  const stamp_ddl =
    'CREATE TABLE stamp (name TEXT PRIMARY KEY, header TEXT, bytes INTEGER NOT NULL);'
  const cases = [
    ['newer', `CREATE TABLE future (id INTEGER PRIMARY KEY); PRAGMA user_version=${next_ver};`],
    ['unversioned', 'CREATE TABLE stray (id INTEGER PRIMARY KEY); PRAGMA user_version=0;'],
    ['half-v1', `${rebuild_v1_early_schema} ${crops_ddl}`],
    ['incomplete-v2', `${stamp_ddl} PRAGMA user_version=${board_file_version};`],
  ] as const
  for (const [label, ddl] of cases) {
    const root = directory_temporary(`refuse-${label}`)
    try {
      const board = path.join(root, board_file_name)
      const db = sqlite_open(board)
      db.exec(ddl)
      db.close()
      const before = sha(board)
      expect(() => BoardEvents.open(disk_open(root)), label).toThrow(StorageError)
      expect(sha(board), label).toBe(before)
    } finally {
      fs.rmSync(root, { recursive: true })
    }
  }
})

test('version 2 gains an empty receipt table without losing chat, ink or revisions', () => {
  const root = directory_temporary('v2-receipts')
  const file = path.join(root, board_file_name)
  try {
    const time = new VirtualTime()
    Board.initialize_native(disk_open(root), '0000000000000001', '0000000000000002')
    const board = Board.open({ disk: disk_open(root), time })
    expect(typeof board.events.say(key(1), 'First', now_ms)).toBe('object')
    expect(board.native.edit({
      base_sequence: 1,
      request_id: 'add-square',
      request: { adds: [sketch_square('shape:keep', 10) as never], updates: [], deletes: [] },
    }, () => true).kind).toBe('written')
    const shapes = board.shapes()
    board.close()
    const db = sqlite_open(file)
    db.exec('DROP TABLE canvas_receipts; PRAGMA user_version=2')
    db.close()

    board_file_open(root, headers_only(root)).close()
    expect(user_version_of(file)).toBe(board_file_version)
    const migrated = sqlite_open(file)
    expect(migrated.prepare('SELECT store, clock, outcomes FROM canvas_receipts').all()).toEqual([])
    migrated.close()
    const again = Board.open({ disk: disk_open(root), time })
    expect(again.events.chat().messages.map(m => m.text)).toEqual(['First'])
    expect(again.shapes()).toEqual(shapes)
    expect(again.native.revision).toBe(1)
    again.close()
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('an inconsistent receipt layout is refused before migration or repair', () => {
  for (const sql of [
    'DROP TABLE canvas_receipts',
    'PRAGMA user_version=3; DROP TABLE canvas_receipts',
    'PRAGMA user_version=3; ALTER TABLE canvas_receipts DROP COLUMN outcomes',
    'ALTER TABLE canvas_receipts DROP COLUMN outcomes',
    'ALTER TABLE canvas_receipts RENAME COLUMN clock TO other',
    'PRAGMA user_version=2',
    'DROP TABLE canvas_receipts; DROP TABLE revisions; PRAGMA user_version=2',
    'PRAGMA user_version=1; ALTER TABLE canvas_receipts ADD COLUMN future TEXT',
  ]) {
    const root = directory_temporary('inconsistent-receipts')
    try {
      BoardEvents.open(disk_open(root)).say(key(1), 'First', now_ms)
      const file = path.join(root, board_file_name)
      const db = sqlite_open(file)
      db.exec(sql)
      db.close()
      const before = sha(file)
      expect(() => board_file_open(root, headers_only(root)), sql).toThrow(StorageError)
      expect(sha(file), sql).toBe(before)
    } finally {
      fs.rmSync(root, { recursive: true })
    }
  }
})

test('the private version 1 layout with scoped receipts keeps its outcomes', () => {
  const root = directory_temporary('v1-scoped')
  try {
    const { old } = old_files()
    const board = board_file_open(root, old)
    board.write('asks.state', kept('asks.state', '[1]'))
    board.close()
    const file = path.join(root, board_file_name)
    const db = sqlite_open(file)
    const outcomes = '{"0":[1,0]}'
    db.prepare('INSERT INTO canvas_receipts VALUES(?, 0, ?)').run('device:pen', outcomes)
    db.exec('PRAGMA user_version=1')
    db.close()
    board_file_open(root, old).close()
    expect(user_version_of(file)).toBe(board_file_version)
    const migrated = sqlite_open(file)
    expect(migrated.prepare('SELECT * FROM canvas_receipts').all()).toEqual([
      { store: 'device:pen', clock: 0, outcomes },
    ])
    migrated.close()
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('version 3 drops only rewrite data and preserves receipt clocks and masks', () => {
  const root = directory_temporary('v3-receipts')
  try {
    const { old } = old_files()
    const board = board_file_open(root, old)
    board.write('asks.state', kept('asks.state', '[1]'))
    board.close()
    const file = path.join(root, board_file_name)
    const db = sqlite_open(file)
    const insert = db.prepare('INSERT INTO canvas_receipts VALUES(?, ?, ?)')
    insert.run('device:pen', 3, JSON.stringify({
      1: [1, 0], 2: [[1, 0]], pushRewrites: { 1: { 'shape:a': { x: ['put', 5] } } },
    }))
    insert.run('device:other', 2, null)
    insert.run('guest:ink', 0, '{"0":[]}')
    db.exec('PRAGMA user_version=3')
    db.close()

    board_file_open(root, old).close()
    expect(user_version_of(file)).toBe(4)
    const migrated = sqlite_open(file)
    expect(migrated.prepare('SELECT * FROM canvas_receipts ORDER BY rowid').all()).toEqual([
      { store: 'device:pen', clock: 3, outcomes: '{"1":[1,0],"2":[[1,0]]}' },
      { store: 'device:other', clock: 2, outcomes: null },
      { store: 'guest:ink', clock: 0, outcomes: '{"0":[]}' },
    ])
    migrated.close()
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a cut-short old file never replaces the whole copy in the board file', () => {
  const directory = directory_temporary('cut-short')
  try {
    const takes = kept('takes.state', JSON.stringify({ takes: [], pad: 'p'.repeat(200) }))
    const asks = kept('asks.state', JSON.stringify({ asks: [1] }))
    disk_open(directory).write_atomic('asks.state', asks)
    disk_open(directory).write_atomic('takes.state', takes)

    const cut_short = takes.slice(0, takes.length - 50)
    fs.writeFileSync(path.join(directory, 'asks.state'),
      kept('asks.state', JSON.stringify({ asks: [2] })))
    fs.writeFileSync(path.join(directory, 'takes.state'), cut_short)
    disk_open(directory).write_atomic('asks.state', asks)
    fs.writeFileSync(path.join(directory, 'takes.state'), takes)
    expect(disk_open(directory).read('takes.state')).toEqual(takes)

    fs.writeFileSync(path.join(directory, 'asks.state'),
      kept('asks.state', JSON.stringify({ asks: [3] })))
    fs.writeFileSync(path.join(directory, 'takes.state'),
      kept('asks.state', JSON.stringify({ asks: [2] })))
    disk_open(directory).write_atomic('asks.state',
      kept('asks.state', JSON.stringify({ asks: [3] })))
    fs.writeFileSync(path.join(directory, 'takes.state'), takes)
    expect(disk_open(directory).read('takes.state')).toEqual(takes)

    const backup = fs.readFileSync(path.join(directory, 'asks.state'))
    fs.renameSync(path.join(directory, 'asks.state'), path.join(directory, 'asks.backup'))
    fs.mkdirSync(path.join(directory, 'asks.state'))
    const taken = kept('takes.state', JSON.stringify({ takes: [3] }))
    fs.writeFileSync(path.join(directory, 'takes.state'), taken)
    disk_open(directory).write_atomic('takes.state', taken)

    const sql = sqlite_open(path.join(directory, board_file_name))
    const stamp = sql.prepare("SELECT header FROM stamp WHERE name='asks.state'").get()
    const kept_row = sql.prepare("SELECT bytes FROM files WHERE name='asks.state'").get()
    sql.close()
    expect(stamp?.header).toBe(first_line(backup))
    expect(kept_row).toBeDefined()
    expect(Buffer.from(kept_row!.bytes as Uint8Array)).toEqual(Buffer.from(backup))

    fs.rmdirSync(path.join(directory, 'asks.state'))
    fs.renameSync(path.join(directory, 'asks.backup'), path.join(directory, 'asks.state'))
    expect(disk_open(directory).read('takes.state')).toEqual(taken)
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('a cut-short mirror copy never hides the whole copy in the board file', () => {
  const root = directory_temporary('cut-mirror')
  try {
    Board.initialize_native(disk_open(root), '0000000000000001', '0000000000000002')
    const time = new VirtualTime()
    const board = Board.open({ disk: disk_open(root), time })
    const shape = sketch_square('shape:ink', 1)
    board['room'].storage.transaction((tx) => tx.set(shape.id, shape))
    board.close()

    const mirrors = ['board.snapshot', 'native.journal'] as const
    for (const name of mirrors) {
      const file = path.join(root, name)
      const whole = fs.readFileSync(file)
      fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
      expect(disk_open(root).read(name)).toEqual(new Uint8Array(whole))
      fs.writeFileSync(file, whole)
    }
    for (const name of mirrors) {
      const file = path.join(root, name)
      const whole = fs.readFileSync(file)
      fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
    }
    let reopened: string[] | 'unopened'
    try {
      const opened = Board.open({ disk: disk_open(root), time })
      reopened = opened.shapes().map((record) => record.id)
      opened.close()
    } catch {
      reopened = 'unopened'
    }
    expect(reopened).toEqual(['shape:ink'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a cut-short events state still opens the chat its board file holds', () => {
  const root = directory_temporary('cut-events')
  try {
    const disk = disk_open(root)
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    expect(typeof BoardEvents.open(disk).say(key(1), 'Hello', now_ms)).toBe('object')
    const file = path.join(root, 'events.state')
    const whole = fs.readFileSync(file)
    fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
    let reopened: string[] | 'unopened'
    try {
      const board = Board.open({ disk: disk_open(root), time: new VirtualTime() })
      reopened = board.events.chat().messages.map((message) => message.text)
      board.close()
    } catch {
      reopened = 'unopened'
    }
    expect(reopened).toEqual(['Hello'])
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a damaged canvas schema opens as damaged storage', () => {
  const root = directory_temporary('schema')
  try {
    Board.initialize_native(disk_open(root), '0000000000000001', '0000000000000002')
    const time = new VirtualTime()
    Board.open({ disk: disk_open(root), time }).close()
    const db = sqlite_open(path.join(root, board_file_name))
    try {
      const row = db.prepare('SELECT schema FROM canvas_metadata').get() as { schema: string }
      db.prepare('UPDATE canvas_metadata SET schema = ?').run(
        row.schema.replace('"sequences"', '"sequencfs"'),
      )
    } finally {
      db.close()
    }
    let damaged: unknown
    try {
      Board.open({ disk: disk_open(root), time })
    } catch (error) {
      damaged = error
    }
    expect(damaged).toBeInstanceOf(StorageError)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a single flipped bit in a saved canvas is refused as damaged storage', () => {
  const root = directory_temporary('canvas-bit')
  try {
    Board.initialize_native(disk_open(root), '0000000000000001', '0000000000000002')
    const time = new VirtualTime()
    const board = Board.open({ disk: disk_open(root), time })
    const shape = sketch_square('shape:bit', 12345)
    board['room'].storage.transaction((tx) => tx.set(shape.id, shape))
    board.close()

    const file = path.join(root, board_file_name)
    const db = sqlite_open(file)
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally {
      db.close()
    }
    const bytes = fs.readFileSync(file)
    const needle = Buffer.from('"x":12345')
    const at = bytes.indexOf(needle)
    expect(at).toBeGreaterThan(-1)
    bytes[at + needle.length - 1] = bytes[at + needle.length - 1]! ^ 1
    fs.writeFileSync(file, bytes)

    let damaged: unknown
    try {
      Board.open({ disk: disk_open(root), time }).close()
    } catch (error) {
      damaged = error
    }
    expect(damaged).toBeInstanceOf(StorageError)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a cut-short takes or asks file still reads the whole copy in the board file', () => {
  const root = directory_temporary('cut-held')
  try {
    const cases = [
      ['takes.state', kept('takes.state', JSON.stringify({ takes: [], pad: 'p'.repeat(200) }))],
      ['asks.state', kept('asks.state', JSON.stringify({ asks: [1], pad: 'q'.repeat(200) }))],
    ] as const
    for (const [name, bytes] of cases) disk_open(root).write_atomic(name, bytes)
    for (const [name, bytes] of cases) {
      fs.writeFileSync(path.join(root, name), bytes.subarray(0, bytes.length - 20))
      expect(disk_open(root).read(name)).toEqual(bytes)
      fs.writeFileSync(path.join(root, name), bytes)
    }
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a cut-short SQLite events state still reads and writes its board file', () => {
  const root = directory_temporary('cut-events-sqlite')
  try {
    events_seed(root, 'approved')
    BoardEvents.open(disk_open(root)).say(key(1), 'Hello', now_ms)
    const file = path.join(root, 'events.state')
    const whole = fs.readFileSync(file)
    fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
    let messages: string[] | 'unopened'
    try {
      BoardEvents.open(disk_open(root)).say(key(2), 'After', now_ms)
      messages = said(root)
    } catch {
      messages = 'unopened'
    }
    expect(messages).toEqual(['Hello', 'After'])
    expect(read_alone(root).messages.map((one) => one.text)).toEqual(['Hello', 'After'])
    const db = sqlite_open(file)
    db.exec('PRAGMA user_version=0')
    db.close()
    BoardEvents.open(disk_open(root)).say(key(3), 'Version', now_ms)
    expect(said(root)).toEqual(['Hello', 'After', 'Version'])
    expect(read_alone(root).messages.map((one) => one.text)).toEqual([
      'Hello', 'After', 'Version',
    ])
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a damaged SQLite receipt index is rebuilt on the next journal write', () => {
  const root = directory_temporary('sqlite-receipt-index')
  try {
    events_seed(root, 'approved')
    BoardEvents.open(disk_open(root)).say(key(1), 'Hello', now_ms)
    const file = path.join(root, 'events.state')
    const bytes = fs.readFileSync(file)
    const needle = Buffer.from(answered(1).request_id)
    const at = bytes.lastIndexOf(needle)
    expect(at).toBeGreaterThan(-1)
    bytes[at + needle.length - 1] = bytes[at + needle.length - 1]! ^ 1
    fs.writeFileSync(file, bytes)
    BoardEvents.open(disk_open(root)).say(key(2), 'After', now_ms)
    expect(said(root)).toEqual(['Hello', 'After'])
    expect(read_alone(root).messages.map((one) => one.text)).toEqual(['Hello', 'After'])
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('an unknown SQLite journal layout never replaces its newer mirror', () => {
  const root = directory_temporary('sqlite-layout')
  const donor = directory_temporary('sqlite-layout-donor')
  try {
    events_seed(root, 'approved')
    events_seed(donor, 'approved')
    BoardEvents.open(disk_open(root)).say(key(1), 'Hello', now_ms)
    BoardEvents.open(disk_open(donor)).say(key(1), 'Hello', now_ms)
    BoardEvents.open(disk_open(donor)).say(key(2), 'Newer', now_ms)
    const file = path.join(root, 'events.state')
    fs.copyFileSync(path.join(donor, 'events.state'), file)
    const db = sqlite_open(file)
    db.exec('PRAGMA user_version=2')
    db.close()
    fs.truncateSync(file, 3 * event_journal_bytes_max + 1)
    const before = sha(file)
    expect(() => BoardEvents.open(disk_open(root)).chat()).toThrow(StorageError)
    expect(sha(file)).toBe(before)
  } finally {
    fs.rmSync(root, { recursive: true })
    fs.rmSync(donor, { recursive: true })
  }
})

test('a saved shape with non-object metadata opens with object metadata', () => {
  const root = directory_temporary('meta-repair')
  try {
    Board.initialize_native(disk_open(root), '0000000000000001', '0000000000000002')
    const time = new VirtualTime()
    const board = Board.open({ disk: disk_open(root), time })
    const shape = { ...sketch_square('shape:bad-meta', 1), meta: null }
    board['room'].storage.transaction((tx) => tx.set(shape.id, shape as never))
    board.close()
    const reopened = Board.open({ disk: disk_open(root), time })
    try {
      expect(reopened['room'].getRecord('shape:bad-meta')?.meta).toEqual({})
    } finally {
      reopened.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a missing takes, asks or events file never hides or erases its whole copy', () => {
  const root = directory_temporary('missing-held')
  try {
    const disk = disk_open(root)
    expect(typeof BoardEvents.open(disk).say(key(1), 'Hello', now_ms)).toBe('object')
    const takes = kept('takes.state', JSON.stringify({ takes: [1] }))
    disk.write_atomic('takes.state', takes)
    disk.write_atomic('asks.state', kept('asks.state', JSON.stringify({ asks: [1] })))
    fs.rmSync(path.join(root, 'events.state'))
    fs.rmSync(path.join(root, 'takes.state'))

    expect(said(root)).toEqual(['Hello'])
    expect(disk_open(root).read('takes.state')).toEqual(takes)

    const asks = kept('asks.state', JSON.stringify({ asks: [2] }))
    disk_open(root).write_atomic('asks.state', asks)
    expect(said(root)).toEqual(['Hello'])
    expect(disk_open(root).read('takes.state')).toEqual(takes)

    expect(typeof BoardEvents.open(disk_open(root)).say(key(2), 'Again', now_ms)).toBe('object')
    expect(said(root)).toEqual(['Hello', 'Again'])
    expect(disk_open(root).read('takes.state')).toEqual(takes)

    fs.rmSync(path.join(root, 'asks.state'))
    expect(disk_open(root).read('asks.state')).toEqual(asks)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed restore of an earlier mirror never exposes the refused write', () => {
  const directory = directory_temporary('undo-failed')
  try {
    const { old, refused } = old_files()
    const file = board_file_open(directory, old)
    const before_asks = kept('asks.state', '[1]')
    const before_events = kept('events.state', JSON.stringify(counted))
    file.write('asks.state', before_asks)
    file.write('events.state', before_events)
    const restore = old.restore
    old.restore = (name, bytes) => {
      if (name === 'asks.state' && bytes !== null) throw new StorageError('restore refused')
      restore(name, bytes)
    }
    refused.add('events.state')
    expect(() => file.transaction(() => {
      file.write('asks.state', kept('asks.state', '[2]'))
      const next = kept('events.state', JSON.stringify({ ...counted, changes_count: 2 }))
      file.write('events.state', next)
    })).toThrow('events.state refused')
    expect(file.read('asks.state')).toEqual(before_asks)
    expect(file.read('events.state')).toEqual(before_events)
    file.close()
    const reopened = board_file_open(directory, old)
    expect(reopened.read('asks.state')).toEqual(before_asks)
    expect(reopened.read('events.state')).toEqual(before_events)
    reopened.close()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a transient read error after a committed wake write does not abort the change', async () => {
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardWake } = await import('./board_wake')
  const { wake_read } = await import('./wake_store')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const disk = env.disk as SimulatedDisk
  const registry = BoardRegistry.open(env)
  try {
    const key = 'a'.repeat(64)
    disk.write_atomic('whiteboard.key', Buffer.from(key))
    const link = registry.link('owner')
    if (link.kind !== 'created') throw new Error(link.kind)
    const lookup = registry.board(link.session.id)
    if (lookup.kind !== 'board') throw new Error(lookup.kind)
    const wake = new BoardWake({ registry, disk, key, time, on_fatal: () => {} })
    wake.recover()
    expect(wake.enable(lookup.board, 'r')).toBeNull()
    const read = disk.read.bind(disk)
    let faults = 1
    disk.read = (name) => {
      if (name === 'wake.registry' && faults > 0) {
        faults -= 1
        throw new StorageError('Cannot read wake.registry.')
      }
      return read(name)
    }
    let failure: unknown = null
    try {
      wake.disable(lookup.board)
    } catch (error) {
      failure = error
    }
    disk.read = read
    expect(failure).toBeNull()
    expect(wake.status(lookup.board).enabled).toBe(false)
    expect(wake_read(disk)).toEqual([])
    await wake.close()
  } finally {
    registry.destroy()
  }
})


test('a failed repair keeps the whole copy after a cut-short mirror', () => {
  const whole_header = (bytes: Uint8Array) => {
    const line = first_line(bytes)
    const end = bytes.indexOf(10)
    return end >= 0 && end + 1 + Number(line.split(' ')[4]) === bytes.length ? line : ''
  }
  for (const deletion_fails of [false, true]) {
    const directory = directory_temporary(`stale-repair-${deletion_fails ? 'kept' : 'gone'}`)
    try {
      const events = kept('events.state', JSON.stringify(counted))
      const asks = kept('asks.state', JSON.stringify({ asks: [1], pad: 'q'.repeat(400) }))
      const { old, files, refused } = old_files()
      const seed = board_file_open(directory, old)
      seed.write('events.state', events)
      seed.write('asks.state', asks)
      seed.close()
      files.set('asks.state', asks.subarray(0, asks.length - 200))
      old.header = (name) => {
        const bytes = files.get(name)
        return bytes === undefined ? null : whole_header(bytes)
      }
      const restore = old.restore
      old.restore = (name, bytes) => {
        if (deletion_fails ? name === 'asks.state' : (name === 'asks.state' && bytes !== null)) {
          throw new StorageError(`${name} restore refused`)
        }
        restore(name, bytes)
      }
      refused.add('events.state')
      if (deletion_fails) refused.add('asks.state')
      const file = board_file_open(directory, old)
      expect(file.read('asks.state')).toEqual(asks)
      expect(() => file.transaction(() => {
        file.write('asks.state', kept('asks.state', JSON.stringify({ asks: [2] })))
        file.write(
          'events.state', kept('events.state', JSON.stringify({ ...counted, changes_count: 2 })),
        )
      })).toThrow(deletion_fails ? 'asks.state refused' : 'events.state refused')
      const served = (() => {
        try { return file.read('asks.state') } catch { return 'damaged' }
      })()
      expect(served).toEqual(asks)
      file.close()
      const reopened = (() => {
        try { return board_file_open(directory, old) } catch { return null }
      })()
      expect(reopened).not.toBeNull()
      if (reopened !== null) {
        const again = (() => {
          try { return reopened.read('asks.state') } catch { return 'damaged' }
        })()
        expect(again).toEqual(asks)
        reopened.close()
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }
})

test('a repaired first write leaves the board file current for later writes', () => {
  const directory = directory_temporary('repaired-first')
  try {
    fs.writeFileSync(path.join(directory, board_file_name), Buffer.alloc(0))
    const { old, refused } = old_files()
    const file = board_file_open(directory, old)
    refused.add('takes.state')
    const restore = old.restore
    let failed_once = false
    old.restore = (name, bytes) => {
      if (name === 'asks.state' && !failed_once) {
        failed_once = true
        throw new StorageError('asks.state restore refused')
      }
      restore(name, bytes)
    }
    expect(() => file.transaction(() => {
      file.write('asks.state', kept('asks.state', '[1]'))
      file.write('takes.state', kept('takes.state', '[1]'))
    })).toThrow('takes.state refused')
    refused.clear()
    const next = kept('asks.state', '[2]')
    expect(() => file.write('asks.state', next)).not.toThrow()
    expect(file.read('asks.state')).toEqual(next)
    file.close()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})


async function wake_answered_slot() {
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardWake } = await import('./board_wake')
  const { wake_read, wake_save } = await import('./wake_store')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const disk = env.disk as SimulatedDisk
  const registry = BoardRegistry.open(env)
  const key = 'a'.repeat(64)
  disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = registry.link('owner')
  if (link.kind !== 'created') throw new Error(link.kind)
  const lookup = registry.board(link.session.id)
  if (lookup.kind !== 'board') throw new Error(lookup.kind)
  const board = lookup.board
  const first = new BoardWake({ registry, disk, key, time, on_fatal: () => {} })
  expect(first.enable(board, 'receiver')).toBeNull()
  const event_id = '00000000-0000-7000-8000-000000000001'
  const queued = board.events.queue(
    'sketch_notify',
    board.document_state().hash,
    time.now_ms(),
    event_id,
    { request_id: '00000000-0000-7000-8000-000000000002', text: 'Look', include_sketch: false },
  )
  if (typeof queued === 'string') throw new Error(queued)
  const claim = registry.members(board.session).find((m) => m.id === 'initial')
  expect(claim).not.toBeUndefined()
  expect(board.events.stream_next(new Set(), claim!)?.id).toBe(event_id)
  expect(typeof board.event_ack(event_id, 'received')).toBe('object')
  const answered = board.event_ack(event_id, 'updated', 'Done')
  if (typeof answered === 'string') throw new Error(answered)
  wake_save(disk, wake_read(disk).map((record) => ({ ...record, attempt: event_id })))
  await first.close()
  return { time, disk, registry, key, event_id }
}

test('an answered wake attempt recovered after restart is recorded as one reply', async () => {
  const wake = await wake_answered_slot()
  try {
    const replies: string[] = []
    wake.registry.replied = (_session, event, how) => replies.push(`${event.id}:${how}`)
    const recovered = new (await import('./board_wake')).BoardWake({
      registry: wake.registry, disk: wake.disk, key: wake.key, time: wake.time, on_fatal: () => {},
    })
    recovered.recover()
    wake.time.advance(1)
    await Promise.resolve()
    await recovered.close()
    expect(replies).toEqual([`${wake.event_id}:answered`])

    const restarted = new (await import('./board_wake')).BoardWake({
      registry: wake.registry, disk: wake.disk, key: wake.key, time: wake.time, on_fatal: () => {},
    })
    restarted.recover()
    wake.time.advance(1)
    await Promise.resolve()
    await restarted.close()
    expect(replies).toEqual([`${wake.event_id}:answered`])
  } finally {
    wake.registry.destroy()
  }
})

test('a wake answer interrupted before its attempt is cleared is recorded once', async () => {
  const { BoardWake } = await import('./board_wake')
  const wake = await wake_answered_slot()
  try {
    const replies: string[] = []
    wake.registry.replied = (_session, event, how) => replies.push(`${event.id}:${how}`)
    const write_atomic = wake.disk.write_atomic.bind(wake.disk)
    const refused = () => {
      wake.disk.write_atomic = write_atomic
      throw new StorageError('interrupted before the attempt clear')
    }
    wake.disk.write_atomic = refused
    const broken = new BoardWake({
      registry: wake.registry, disk: wake.disk, key: wake.key, time: wake.time, on_fatal: () => {},
    })
    broken.recover()
    wake.time.advance(1)
    await Promise.resolve()
    await broken.close()
    expect(replies).toEqual([])

    const finished = new BoardWake({
      registry: wake.registry, disk: wake.disk, key: wake.key, time: wake.time, on_fatal: () => {},
    })
    finished.recover()
    wake.time.advance(1)
    await Promise.resolve()
    await finished.close()
    expect(replies).toEqual([`${wake.event_id}:answered`])
  } finally {
    wake.registry.destroy()
  }
})
