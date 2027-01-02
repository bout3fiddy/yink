import { afterAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteFeedStore } from './sqlite_feed'
import { feed_rows_max } from '../shared/data_feed'

const temp_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-sqlite-feed-test-'))

afterAll(() => {
  fs.rmSync(temp_dir, { recursive: true, force: true })
})

test('SqliteFeedStore queries read-only and pushes rev pings on external WAL updates', async () => {
  const db_path = path.join(temp_dir, 'live.sqlite')
  const writer = new Database(db_path)
  writer.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE metrics (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
    INSERT INTO metrics VALUES ('jobs', 5);
  `)

  const store = new SqliteFeedStore(temp_dir)
  try {
    const initial = store.query_batch('live', [
      { id: 'q1', sql: 'SELECT v FROM metrics WHERE k = :k', params: { k: 'jobs' } },
      { id: 'q2', sql: 'DELETE FROM metrics' },
    ])
    expect(initial.results.q1).toEqual({ ok: true, rows: [{ v: 5 }] })
    expect(initial.results.q2?.ok).toBe(false)

    const pings: number[] = []
    const unsub = store.subscribe('live', (p) => pings.push(p.rev))

    writer.prepare("UPDATE metrics SET v = 9 WHERE k = 'jobs'").run()

    const deadline = Date.now() + 3500
    while (pings.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80))
    }
    unsub()

    expect(pings.length).toBeGreaterThanOrEqual(1)
    const after = store.query_batch('live', [
      { id: 'q1', sql: 'SELECT v FROM metrics WHERE k = :k', params: { k: 'jobs' } },
    ])
    expect(after.results.q1).toEqual({ ok: true, rows: [{ v: 9 }] })
  } finally {
    store.close()
    writer.close()
  }
})

test('SqliteFeedStore does not evaluate rows beyond the response bound', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-bound-'))
  const database = new Database(path.join(directory, 'live.sqlite'))
  database.exec('CREATE TABLE seed (n INTEGER)')
  database.close()
  const store = new SqliteFeedStore(directory)
  try {
    const sql = `WITH RECURSIVE nums(n) AS (
      SELECT 1
      UNION ALL
      SELECT n + 1 FROM nums WHERE n < ${feed_rows_max + 1}
    )
    SELECT CASE
      WHEN n > ${feed_rows_max} THEN json('not json')
      ELSE n
    END AS n FROM nums`
    const response = store.query_batch('live', [{ id: 'first', sql }])
    expect(response.results.first).toEqual({
      ok: true,
      rows: Array.from({ length: feed_rows_max }, (_, index) => ({ n: index + 1 })),
    })
  } finally {
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('SqliteFeedStore stops an endless query and answers it as an error', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-endless-'))
  const database = new Database(path.join(directory, 'live.sqlite'))
  database.exec('CREATE TABLE runs (n INTEGER); INSERT INTO runs VALUES (1);')
  database.close()
  const script = `
    import { SqliteFeedStore } from ${JSON.stringify(path.join(import.meta.dir, 'sqlite_feed'))}
    const store = new SqliteFeedStore(${JSON.stringify(directory)})
    const sql = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) ' +
      'SELECT COUNT(*) AS count FROM n'
    const response = store.query_batch('live', [{ id: 'q', sql }])
    store.close()
    console.log(JSON.stringify(response.results.q))
  `
  try {
    const run = Bun.spawnSync([process.execPath, '-e', script], {
      timeout: 4000,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(run.exitCode).toBe(0)
    const answer = JSON.parse(run.stdout.toString()) as { ok: boolean; error?: string }
    expect(answer.ok).toBe(false)
    expect(typeof answer.error).toBe('string')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}, 15000)

test('a feed reached by a link or a second name is not read as the board own feed', async () => {
  const room = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-link-room-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-link-outside-'))
  const feeds = path.join(room, 'feeds')
  const previous = process.env.BOARD_DATA_DIR
  try {
    fs.mkdirSync(feeds)
    const secret = path.join(outside, 'secret.sqlite')
    const writer = new Database(secret)
    writer.exec('CREATE TABLE words (word TEXT NOT NULL)')
    writer.prepare('INSERT INTO words VALUES (?)').run('outside-only')
    writer.close()
    const own = path.join(feeds, 'plain.sqlite')
    const local = new Database(own)
    local.exec('CREATE TABLE words (word TEXT NOT NULL)')
    local.prepare('INSERT INTO words VALUES (?)').run('board-own')
    local.close()
    fs.symlinkSync(secret, path.join(feeds, 'linked.sqlite'))
    fs.linkSync(secret, path.join(feeds, 'second.sqlite'))
    const words = [{ id: 'q', sql: 'SELECT word FROM words' }]

    const store = new SqliteFeedStore(feeds)
    try {
      expect(store.query_batch('linked', words).results.q?.ok).toBe(false)
      expect(store.query_batch('second', words).results.q?.ok).toBe(false)
      expect(store.query_batch('plain', words).results.q).toEqual(
        { ok: true, rows: [{ word: 'board-own' }] },
      )
    } finally {
      store.close()
    }

    process.env.BOARD_DATA_DIR = room
    const { feed_list, feed_query } = await import('../cli/feed_commands')
    const opts = { port: null, no_open: false, out: null, file: null, session: null,
      name: null, terminal: false }
    const cli_linked = feed_query({ ...opts, feed: 'linked', sql: 'SELECT word FROM words' })
    expect(cli_linked.kind).toBe('failure')
    const cli_second = feed_query({ ...opts, feed: 'second', sql: 'SELECT word FROM words' })
    expect(cli_second.kind).toBe('failure')
    const cli_plain = feed_query({ ...opts, feed: 'plain', sql: 'SELECT word FROM words' })
    expect(cli_plain.kind).toBe('success')

    fs.symlinkSync(path.join(outside, 'wal'), `${own}-wal`)
    const cli_spoilt = feed_query({ ...opts, feed: 'plain', sql: 'SELECT word FROM words' })
    expect(cli_spoilt.kind).toBe('failure')

    fs.symlinkSync(feeds, path.join(room, 'linked-feeds'))
    expect(() => new SqliteFeedStore(path.join(room, 'linked-feeds'))).toThrow()

    const data = path.join(room, 'data')
    fs.mkdirSync(data)
    fs.symlinkSync(feeds, path.join(data, 'feeds'))
    process.env.BOARD_DATA_DIR = data
    expect(feed_list().kind).toBe('failure')

    const not_a_folder = path.join(room, 'not-a-folder')
    fs.writeFileSync(not_a_folder, 'not a folder')
    process.env.BOARD_DATA_DIR = not_a_folder
    expect(feed_list().kind).toBe('success')
  } finally {
    if (previous === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = previous
    fs.rmSync(room, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
}, 20000)

test('removing a feed file advances its revision and pings subscribers', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-removed-'))
  const file = path.join(directory, 'live.sqlite')
  const writer = new Database(file)
  writer.exec('CREATE TABLE metrics (k TEXT PRIMARY KEY, v INTEGER NOT NULL)')
  writer.close()
  const store = new SqliteFeedStore(directory)
  try {
    const pings: number[] = []
    const stop = store.subscribe('live', (ping) => pings.push(ping.rev))
    const before = store.ping_of('live').rev
    fs.rmSync(file, { force: true })
    const after = store.ping_of('live').rev
    expect(after).toBeGreaterThan(before)
    expect(pings.length).toBeGreaterThan(0)
    stop()
  } finally {
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a feed change between a ping and subscribe reaches the listener', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-subscribe-race-'))
  const database = new Database(path.join(directory, 'live.sqlite'))
  database.exec('CREATE TABLE t (v INTEGER); INSERT INTO t VALUES (1);')
  const store = new SqliteFeedStore(directory)
  try {
    const ping = store.ping_of('live')
    database.prepare('UPDATE t SET v = 2').run()
    const heard: number[] = []
    const off = store.subscribe('live', (event) => heard.push(event.rev))
    off()
    expect(heard).toEqual([ping.rev + 1])
  } finally {
    store.close()
    database.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
