// Generic read-only SQLite feed manager.
// External CLIs write rows to `<feeds_dir>/<name>.sqlite` (WAL mode). Yink opens each
// database strictly read-only, watches WAL/file updates via `feed_fs`, checks
// PRAGMA data_version, and fans out tiny `{ feed, rev, updated_ms }` pings over SSE.

import path from 'node:path'
import {
  feed_dir_ensure,
  feed_dir_watch,
  feed_file_readable,
  feed_file_sig,
  type FeedDirWatch,
} from '../runtime/feed_fs'
import { sqlite_open_readonly, sqlite_work_run, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import {
  compile_readonly_sql,
  feed_batch_max,
  feed_name_valid,
  feed_rows_max,
  type FeedBatchResponse,
  type FeedPingEvent,
  type FeedQueryItem,
  type FeedQueryResult,
  type SqlRow,
  type SqlValue,
} from '../shared/data_feed'
import { time_real, type Time, type TimerHandle } from '../shared/time'

export { compile_readonly_sql }

type FeedHandle = {
  readonly name: string
  readonly file: string
  db: Sqlite | null
  ino: number
  data_version: number
  wal_sig: string
  rev: number
  updated_ms: number
  readonly listeners: Set<(ping: FeedPingEvent) => void>
}

function normalize_row(raw: Record<string, unknown>): SqlRow {
  assert(raw !== null && typeof raw === 'object', 'row is an object')
  const row = Object.create(null) as Record<string, SqlValue>
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) row[k] = null
    else if (typeof v === 'string' || typeof v === 'number') row[k] = v
    else if (typeof v === 'bigint') row[k] = Number(v)
    else if (typeof v === 'boolean') row[k] = v ? 1 : 0
    else row[k] = String(v)
  }
  assert(Object.keys(row).length === Object.keys(raw).length, 'all row keys preserved')
  return row
}

function close_db(handle: FeedHandle): void {
  assert(handle.name.length > 0, 'handle carries a feed name')
  if (!handle.db) return
  try {
    handle.db.close()
  } catch {
    // Ignore close errors on replaced files.
  }
  handle.db = null
  assert(handle.db === null, 'db reference cleared after close')
}

export class SqliteFeedStore {
  private readonly epoch = crypto.randomUUID()
  private readonly handles = new Map<string, FeedHandle>()
  private watcher: FeedDirWatch | null = null
  private debounce: TimerHandle | null = null
  private sweep_timer: TimerHandle | null = null
  private closed = false

  constructor(
    readonly directory: string,
    private readonly time: Time = time_real,
  ) {
    assert(path.isAbsolute(directory), 'feed directory is absolute')
    feed_dir_ensure(directory)
    this.install_watcher()
    assert(this.handles.size === 0, 'store starts with no open feed handles')
  }

  subscribe(name: string, listener: (ping: FeedPingEvent) => void): () => void {
    assert(feed_name_valid(name), 'subscribed feed name is valid')
    const handle = this.ensure_handle(name)
    const notify = handle.listeners.size > 0
    handle.listeners.add(listener)
    this.check_handle(handle, notify)
    this.ensure_sweep()
    assert(handle.listeners.has(listener), 'listener registered on handle')
    return () => {
      handle.listeners.delete(listener)
      this.release_handle(handle)
      if (!this.has_listeners() && this.sweep_timer !== null) {
        this.time.timeout_clear(this.sweep_timer)
        this.sweep_timer = null
      }
    }
  }

  ping_of(name: string): FeedPingEvent {
    assert(feed_name_valid(name), 'ping feed name is valid')
    const handle = this.ensure_handle(name)
    this.check_handle(handle, true)
    assert(handle.rev >= 0, 'feed revision is non-negative')
    return {
      feed: handle.name,
      epoch: this.epoch,
      rev: handle.rev,
      updated_ms: handle.updated_ms,
    }
  }

  query_batch(name: string, queries: readonly FeedQueryItem[]): FeedBatchResponse {
    assert(feed_name_valid(name), 'query feed name is valid')
    const handle = this.ensure_handle(name)
    this.check_handle(handle, true)

    const results = Object.create(null) as Record<string, FeedQueryResult>
    const slice = queries.slice(0, feed_batch_max)
    assert(slice.length <= feed_batch_max, 'batch size is bounded')

    if (!handle.db) {
      for (const q of slice) {
        results[q.id] = { ok: false, error: `Feed "${name}" is not available yet.` }
      }
      return {
        feed: name,
        epoch: this.epoch,
        rev: handle.rev,
        updated_ms: handle.updated_ms,
        results,
      }
    }

    const db = handle.db
    const compiled = slice.map((q) => compile_readonly_sql(q.sql, q.params))
    const wanted = compiled.flatMap((one) =>
      one.ok ? [{ sql: one.sql, args: one.args, rows_max: feed_rows_max }] : [])
    const ran = wanted.length === 0 ? [] : sqlite_work_run(handle.file, wanted)
    let at = 0
    for (let i = 0; i < slice.length; i += 1) {
      const one = compiled[i]!
      if (!one.ok) { results[slice[i]!.id] = { ok: false, error: one.error }; continue }
      const told = ran === null ? null : ran[at]!
      if (ran !== null) at += 1
      results[slice[i]!.id] = told === null ? this.run_query(db, slice[i]!)
        : told.ok ? { ok: true, rows: told.rows as SqlRow[] }
        : { ok: false, error: told.error }
    }
    assert(Object.keys(results).length <= slice.length, 'each query yields at most one result')
    return {
      feed: name,
      epoch: this.epoch,
      rev: handle.rev,
      updated_ms: handle.updated_ms,
      results,
    }
  }

  close(): void {
    assert(!this.closed || this.handles.size === 0, 'closed store holds no open handles')
    this.closed = true
    if (this.debounce !== null) this.time.timeout_clear(this.debounce)
    if (this.sweep_timer !== null) this.time.timeout_clear(this.sweep_timer)
    this.debounce = null
    this.sweep_timer = null
    this.watcher?.close()
    this.watcher = null
    for (const handle of this.handles.values()) close_db(handle)
    this.handles.clear()
    assert(this.handles.size === 0, 'all feed handles released')
  }

  private run_query(db: Sqlite, q: FeedQueryItem): FeedQueryResult {
    assert(q.id.length > 0, 'query carries an id')
    const compiled = compile_readonly_sql(q.sql, q.params)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    try {
      const rows: SqlRow[] = []
      for (const raw of db.prepare(compiled.sql).iterate(...compiled.args)) {
        rows.push(normalize_row(raw))
        if (rows.length === feed_rows_max) break
      }
      assert(rows.length <= feed_rows_max, 'result row count is bounded')
      return { ok: true, rows }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Query failed.'
      return { ok: false, error: msg.slice(0, 240) }
    }
  }

  private has_listeners(): boolean {
    assert(this.handles.size >= 0, 'handles map is valid')
    for (const h of this.handles.values()) {
      if (h.listeners.size > 0) return true
    }
    assert(this.handles.size >= 0, 'checked all handles')
    return false
  }

  private release_handle(handle: FeedHandle): void {
    assert(handle.name.length > 0, 'released handle carries a feed name')
    if (this.handles.get(handle.name) !== handle) return
    if (handle.listeners.size > 0 || handle.db !== null || handle.rev > 0) return
    this.handles.delete(handle.name)
    assert(!this.handles.has(handle.name), 'unused feed handle released')
  }

  private ensure_handle(name: string): FeedHandle {
    assert(feed_name_valid(name), 'feed name matches allowed pattern')
    let handle = this.handles.get(name)
    if (!handle) {
      handle = {
        name,
        file: path.join(this.directory, `${name}.sqlite`),
        db: null,
        ino: 0,
        data_version: 0,
        wal_sig: '',
        rev: 0,
        updated_ms: 0,
        listeners: new Set(),
      }
      this.handles.set(name, handle)
    }
    assert(handle.name === name, 'handle matches requested feed')
    return handle
  }

  private install_watcher(): void {
    assert(this.watcher === null, 'watcher installs once')
    this.watcher = feed_dir_watch(this.directory, (filename) => {
      if (!filename || filename.endsWith('.sqlite') || filename.endsWith('.sqlite-wal')) {
        this.schedule_check()
      }
    })
    assert(!this.closed, 'watcher installed while store is open')
  }

  private schedule_check(): void {
    assert(this.directory.length > 0, 'store has a directory')
    if (this.closed) return
    if (this.debounce !== null) this.time.timeout_clear(this.debounce)
    this.debounce = this.time.timeout_set(() => {
      this.debounce = null
      for (const handle of this.handles.values()) this.check_handle(handle, true)
    }, 120, true)
    assert(this.debounce !== null, 'debounce timer armed')
  }

  // Light safety-net check every 1.5s only while SSE clients are subscribed, catching WAL
  // writes on macOS that do not emit a directory mtime event.
  private ensure_sweep(): void {
    assert(!this.closed, 'sweep only arms while open')
    if (this.sweep_timer !== null) return
    const tick = () => {
      this.sweep_timer = null
      if (this.closed || !this.has_listeners()) return
      for (const handle of this.handles.values()) {
        if (handle.listeners.size > 0) this.check_handle(handle, true)
      }
      if (!this.closed && this.has_listeners()) {
        this.sweep_timer = this.time.timeout_set(tick, 1_500, true)
      }
    }
    this.sweep_timer = this.time.timeout_set(tick, 1_500, true)
    assert(this.sweep_timer !== null, 'sweep timer armed')
  }

  private check_handle(handle: FeedHandle, notify: boolean): void {
    assert(handle.file.endsWith('.sqlite'), 'handle targets a sqlite file')
    const main = feed_file_sig(handle.file)
    const wal = feed_file_sig(`${handle.file}-wal`)
    const combined_sig = `${main.sig}|${wal.sig}`

    if (!main.exists) {
      close_db(handle)
      handle.ino = 0
      handle.data_version = 0
      this.release_handle(handle)
      return
    }

    const reopened = this.ensure_open(handle, main.ino)
    if (!handle.db) {
      this.release_handle(handle)
      return
    }

    const dv = read_data_version(handle.db, handle.data_version)
    if (dv === null) return

    const changed = reopened || dv !== handle.data_version || combined_sig !== handle.wal_sig
    if (!changed) return

    handle.data_version = dv
    handle.wal_sig = combined_sig
    handle.rev += 1
    handle.updated_ms = this.time.now_ms()
    assert(handle.rev >= 1, 'changed feed advances rev')

    if (!notify) return
    const ping: FeedPingEvent = {
      feed: handle.name,
      epoch: this.epoch,
      rev: handle.rev,
      updated_ms: handle.updated_ms,
    }
    for (const fn of handle.listeners) fn(ping)
  }

  private ensure_open(handle: FeedHandle, ino: number): boolean {
    assert(ino >= 0, 'inode is non-negative')
    if (!feed_file_readable(handle.file)) {
      close_db(handle)
      return false
    }
    if (handle.db && handle.ino === ino) return false
    close_db(handle)
    try {
      handle.db = sqlite_open_readonly(handle.file)
      handle.ino = ino
      assert(handle.db !== null, 'opened readonly sqlite connection')
      return true
    } catch {
      handle.db = null
      return false
    }
  }
}

function read_data_version(db: Sqlite, fallback: number): number | null {
  assert(Number.isFinite(fallback), 'fallback data_version is finite')
  try {
    const row = db.prepare('PRAGMA data_version').get()
    const raw = row ? Object.values(row)[0] : fallback
    const dv = typeof raw === 'number' ? raw : Number(raw ?? fallback)
    assert(Number.isFinite(dv), 'PRAGMA data_version returns a finite number')
    return dv
  } catch {
    return null
  }
}
