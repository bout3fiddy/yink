// Domain-agnostic client store for live SQLite canvas feeds:
// - Generic per-viewer local state (Record<string, string>) in tldraw atoms
// - One change stream per feed referenced on the current page (feed_stream.ts)
// - Microtask-batched read-only SQL queries + localStorage offline cache
// - Generic camera navigation router + back stack over Yink's camera_glide

import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { atom, Box, react, useValue, Vec, type Editor, type TLShape } from 'tldraw'
import {
  data_bound_read,
  data_widget_read,
  feed_batch_max,
  feed_body_bytes_max,
  feed_query_url,
  sql_param_name_end,
  state_defaults_read,
  view_anchor_read,
  type FeedBatchResponse,
  type FeedPingEvent,
  type FeedQueryItem,
  type FeedQueryResult,
  type SqlValue,
  type ViewAnchorMeta,
} from '../shared/data_feed'
import { feed_cache_prefix, feeds_chars, feeds_drop } from './device_marks'
import { feed_follow } from './feed_stream'
import { page_write, reply_unused } from './page_generation'
import { camera_glide } from './view_glide'

export type NavHistoryEntry = {
  readonly view: string
  readonly label: string
  readonly camera: { readonly x: number; readonly y: number; readonly z: number }
}

type ActiveQuery = {
  readonly key: string
  readonly feed: string
  readonly sql: string
  readonly params: Readonly<Record<string, SqlValue>>
}

// Which state of a feed an answer is of. The count starts again with the computer's program, so
// alone it could name two states.
type FeedMark = {
  readonly epoch: string
  readonly rev: number
}

const mark_of = (said: Pick<FeedPingEvent, 'epoch' | 'rev'>): FeedMark => ({
  epoch: said.epoch ?? '',
  rev: said.rev,
})

const mark_same = (a: FeedMark | undefined, b: FeedMark | undefined) =>
  a?.epoch === b?.epoch && a?.rev === b?.rev

const cache_prefix = feed_cache_prefix

// A browser gives an address about five million characters, and drafts and marks come first.
const caches_chars_max = 1024 * 1024

const retry_ms_first = 2_000
const retry_ms_max = 30_000

const query_unaskable_error = 'Query with its values exceeds the size limit.'

const wire_encoder = new TextEncoder()
const queries_envelope_bytes = wire_encoder.encode('{"queries":[]}').byteLength

function item_wire_bytes(item: FeedQueryItem): number {
  return wire_encoder.encode(JSON.stringify(item)).byteLength
}

function body_chunks(batch: readonly FeedQueryItem[]): FeedQueryItem[][] {
  const chunks: FeedQueryItem[][] = []
  let chunk: FeedQueryItem[] = []
  let bytes = queries_envelope_bytes
  for (const item of batch) {
    const size = item_wire_bytes(item)
    const full = chunk.length >= feed_batch_max
    if (chunk.length > 0 && (full || bytes + 1 + size > feed_body_bytes_max)) {
      chunks.push(chunk)
      chunk = []
      bytes = queries_envelope_bytes
    }
    chunk.push(item)
    bytes += (chunk.length === 1 ? 0 : 1) + size
  }
  if (chunk.length > 0) chunks.push(chunk)
  return chunks
}

function read_cache(session: string): Map<string, FeedQueryResult> {
  try {
    const raw = localStorage.getItem(cache_prefix + session)
    if (!raw) return new Map()
    const parsed = JSON.parse(raw) as Record<string, FeedQueryResult>
    return parsed && typeof parsed === 'object' ? new Map(Object.entries(parsed)) : new Map()
  } catch {
    return new Map()
  }
}

function write_cache(session: string, results: ReadonlyMap<string, FeedQueryResult>): void {
  try {
    const key = cache_prefix + session
    const entries = [...results.entries()].slice(-120)
    const text = JSON.stringify(Object.fromEntries(entries))

    if (text.length > caches_chars_max) return localStorage.removeItem(key)

    const others = feeds_chars(() => localStorage, key)
    if (text.length + others > caches_chars_max) feeds_drop(() => localStorage, key)
    localStorage.setItem(key, text)
  } catch {
    // Ignore storage quota limits.
  }
}

function stable_key(feed: string, sql: string, params: Readonly<Record<string, SqlValue>>): string {
  const sorted = Object.keys(params)
    .sort()
    .map((k) => `${k}=${JSON.stringify(params[k])}`)
    .join('&')
  return `${feed}::${sql}::${sorted}`
}

// Extracts only the `:param` names referenced in `sql` so a query re-runs ONLY when a param it
// actually uses changes (and never when an unrelated state key changes!).
export function sql_param_names(sql: string): readonly string[] {
  const found = new Set<string>()
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]!
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch
      i += 1
      while (i < sql.length) {
        if (sql[i] === close) {
          i += 1
          if (ch !== '[' && sql[i] === close) i += 1
          else break
        } else {
          i += 1
        }
      }
      continue
    }
    if ((ch === '-' && sql[i + 1] === '-') || (ch === '/' && sql[i + 1] === '*')) {
      i += 2
      if (ch === '-') {
        while (i < sql.length && sql[i] !== '\n') i += 1
      } else {
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
        i = Math.min(sql.length, i + 2)
      }
      continue
    }
    if (ch === ':' && i + 1 < sql.length) {
      const end = sql_param_name_end(sql, i + 1)
      if (end > i + 1) {
        found.add(sql.slice(i + 1, end))
        i = end
        continue
      }
    }
    i += 1
  }
  return [...found]
}

export class DataFeedStore {
  readonly state = atom<Readonly<Record<string, string>>>('data feed state', {})
  readonly results = atom<ReadonlyMap<string, FeedQueryResult>>('data feed results', new Map())
  readonly active_view = atom<string>('data feed view', 'all')
  readonly history = atom<readonly NavHistoryEntry[]>('data feed history', [])
  private readonly editor_atom = atom<Editor | null>('data feed editor', null)

  private stop_editor_watch: (() => void) | null = null
  private readonly streams = new Map<string, () => void>()
  private readonly mounted = new Map<string, { q: ActiveQuery; count: number }>()
  // The newest state heard of each feed, and the one each query's answer is of.
  private readonly newest = new Map<string, FeedMark>()
  private readonly fetched = new Map<string, FeedMark>()
  private readonly failed = atom<ReadonlyMap<string, FeedQueryResult>>(
    'data feed failed',
    new Map(),
  )
  private readonly pending_feeds = new Set<string>()
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retry_waits = new Map<string, number>()
  private flush_scheduled = false
  private cache_loaded = false
  private initial_framed = false
  private disposed = false

  constructor(readonly session: string) {}

  private ensure_cache(): void {
    if (this.cache_loaded) return
    this.cache_loaded = true
    const cached = read_cache(this.session)
    if (cached.size > 0) this.results.set(cached)
  }

  attach(editor: Editor | null): void {
    this.stop_editor_watch?.()
    this.stop_editor_watch = null
    this.editor_atom.set(editor)
    if (!editor) return

    const stop_shapes = react('data feed page sync', () => {
      const shapes = editor.getCurrentPageShapes()
      const feeds = new Set<string>()
      const defaults = Object.create(null) as Record<string, string>

      for (const shape of shapes) {
        const w = data_widget_read(shape.meta)
        if (w) feeds.add(w.feed)
        const b = data_bound_read(shape.meta)
        if (b) feeds.add(b.feed)
        const d = state_defaults_read(shape.meta)
        if (d) Object.assign(defaults, d)
      }

      if (Object.keys(defaults).length > 0) {
        const current = this.state.get()
        let missing = false
        for (const k of Object.keys(defaults)) {
          if (!Object.prototype.hasOwnProperty.call(current, k)) {
            missing = true
            break
          }
        }
        if (missing) this.state.set({ ...defaults, ...current })
      }

      this.sync_streams(feeds)

      if (!this.initial_framed && this.views(editor).length > 0) {
        this.initial_framed = true
        setTimeout(() => {
          if (!this.disposed && this.editor_atom.get() === editor) {
            this.go('all', undefined, false)
          }
        }, 60)
      }
    })

    const stop_selection = react('data bound selection', () => {
      const only = editor.getOnlySelectedShape()
      const bound = only ? data_bound_read(only.meta) : null
      if (bound?.tap_set) this.patch(bound.tap_set)
    })

    this.stop_editor_watch = () => {
      stop_shapes()
      stop_selection()
    }
  }

  patch(update: Readonly<Record<string, string>>): void {
    const prev = this.state.get()
    const coerced = Object.create(null) as Record<string, string>
    let changed = false
    for (const [k, v] of Object.entries(update)) {
      const text = String(v)
      coerced[k] = text
      if (prev[k] !== text) changed = true
    }
    if (!changed) return
    this.state.set({ ...prev, ...coerced })
  }

  register(
    feed: string,
    sql: string,
    params: Readonly<Record<string, SqlValue>>,
  ): { key: string; unregister: () => void } {
    this.ensure_cache()
    const key = stable_key(feed, sql, params)
    const existing = this.mounted.get(key)
    if (existing) {
      existing.count += 1
    } else {
      this.mounted.set(key, { q: { key, feed, sql, params }, count: 1 })
    }
    if (!this.current(feed, key)) this.schedule_flush(feed)
    return {
      key,
      unregister: () => {
        const cur = this.mounted.get(key)
        if (!cur) return
        cur.count -= 1
        if (cur.count <= 0) {
          this.mounted.delete(key)
          if (!this.has_stale(cur.q.feed)) this.clear_retry(cur.q.feed)
        }
      },
    }
  }

  views(ed?: Editor | null): readonly ViewAnchorMeta[] {
    const editor = ed ?? this.editor_atom.get()
    if (!editor) return []
    const by_id = new Map<string, ViewAnchorMeta>()
    for (const shape of editor.getCurrentPageShapes()) {
      const anchor = view_anchor_read(shape.meta)
      if (anchor && !by_id.has(anchor.id)) by_id.set(anchor.id, anchor)
    }
    return [...by_id.values()].sort((a, b) => a.order - b.order)
  }

  go(target: string, state_patch?: Readonly<Record<string, string>>, record_history = true): void {
    if (state_patch) this.patch(state_patch)
    const editor = this.editor_atom.get()
    if (!editor) return

    const box = this.bounds_for(editor, target)
    if (!box) return

    const current = editor.getCamera()
    const prev = this.active_view.get()
    if (record_history && prev !== target) {
      const home_label = this.views(editor).find((v) => v.home)?.label ?? 'All'
      const prev_label =
        prev === 'all' ? home_label : (this.views(editor).find((v) => v.id === prev)?.label ?? prev)
      const stack = this.history.get()
      this.history.set([
        ...stack.slice(-11),
        { view: prev, label: prev_label, camera: { x: current.x, y: current.y, z: current.z } },
      ])
    }

    this.active_view.set(target)
    glide_to_box(editor, box, target === 'all' ? 52 : 76)
  }

  back(): void {
    const editor = this.editor_atom.get()
    const stack = this.history.get()
    if (!editor || stack.length === 0) return
    const prev = stack[stack.length - 1]!
    this.history.set(stack.slice(0, -1))
    this.active_view.set(prev.view)
    camera_glide(editor, new Vec(prev.camera.x, prev.camera.y, prev.camera.z))
  }

  dispose(): void {
    this.disposed = true
    this.stop_editor_watch?.()
    this.stop_editor_watch = null
    for (const stop of this.streams.values()) stop()
    this.streams.clear()
    for (const timer of this.retries.values()) clearTimeout(timer)
    this.retries.clear()
    this.retry_waits.clear()
  }

  private bounds_for(editor: Editor, target: string): Box | null {
    const matched: TLShape[] = []
    const home_only = target === 'all' && this.views(editor).some((v) => v.home)
    for (const shape of editor.getCurrentPageShapes()) {
      const anchor = view_anchor_read(shape.meta)
      if (!anchor) continue
      if (target === 'all' ? !home_only || anchor.home : anchor.id === target) matched.push(shape)
    }
    if (matched.length === 0) return null
    const boxes = matched
      .map((s) => editor.getShapePageBounds(s.id))
      .filter((b): b is Box => b !== undefined)
    return boxes.length > 0 ? Box.Common(boxes) : null
  }

  private sync_streams(wanted: ReadonlySet<string>): void {
    for (const [name, stop] of this.streams) {
      if (!wanted.has(name)) {
        stop()
        this.streams.delete(name)
      }
    }
    for (const name of wanted) {
      if (!this.streams.has(name)) {
        this.streams.set(name, this.open_stream(name))
      }
    }
  }

  private open_stream(name: string): () => void {
    return feed_follow(name, (ping) => {
      if (this.disposed) return
      this.newest.set(name, mark_of(ping))
      // Also when nothing changed: what could not be asked while the way was lost is asked now.
      this.schedule_flush(name)
    })
  }

  // Whether a query's answer is of the newest state heard of its feed and is not a failure that
  // may clear by itself.
  private current(feed: string, key: string): boolean {
    const fetched = this.fetched.get(key)
    const result = this.results.get().get(key)
    if (fetched === undefined || result === undefined || !result.ok) return false
    return mark_same(fetched, this.newest.get(feed))
  }

  private has_stale(feed: string): boolean {
    for (const { q } of this.mounted.values()) {
      if (q.feed === feed && !this.current(feed, q.key)) return true
    }
    return false
  }

  private note_unreachable(feed: string): void {
    const prior = this.failed.get()
    if (prior.has(feed)) return
    const next = new Map(prior)
    next.set(feed, { ok: false, error: 'The feed could not be reached.' })
    this.failed.set(next)
  }

  private clear_unreachable(feed: string): void {
    const prior = this.failed.get()
    if (!prior.has(feed)) return
    const next = new Map(prior)
    next.delete(feed)
    this.failed.set(next)
  }

  result_for(feed: string, key: string): FeedQueryResult | null {
    return this.results.get().get(key) ?? this.failed.get().get(feed) ?? null
  }

  private failed_request(feed: string): void {
    this.note_unreachable(feed)
    this.retry_later(feed)
  }

  private request_answered(feed: string): void {
    this.clear_unreachable(feed)
    if (this.has_stale(feed)) this.retry_later(feed)
    else this.clear_retry(feed)
  }

  private clear_retry(feed: string): void {
    this.clear_unreachable(feed)
    const timer = this.retries.get(feed)
    if (timer !== undefined) clearTimeout(timer)
    this.retries.delete(feed)
    this.retry_waits.delete(feed)
  }

  private retry_later(feed: string): void {
    if (this.disposed || this.retries.has(feed)) return
    if (!this.has_stale(feed)) return this.clear_retry(feed)
    const wait_ms = this.retry_waits.get(feed) ?? retry_ms_first
    this.retry_waits.set(feed, Math.min(wait_ms * 2, retry_ms_max))
    const timer = setTimeout(() => {
      this.retries.delete(feed)
      if (!this.disposed) this.schedule_flush(feed)
    }, wait_ms)
    this.retries.set(feed, timer)
  }

  private show_unaskable(queries: ReadonlyMap<string, FeedQueryResult>): void {
    const shown = new Map(this.results.get())
    let shown_changed = false
    for (const [key, result] of queries) {
      const prior = shown.get(key)
      if (prior?.ok === false && prior.error === query_unaskable_error) continue
      shown.set(key, result)
      shown_changed = true
    }
    if (!shown_changed) return
    this.results.set(shown)
    write_cache(this.session, shown)
  }

  private schedule_flush(feed: string): void {
    this.pending_feeds.add(feed)
    if (this.flush_scheduled) return
    this.flush_scheduled = true
    queueMicrotask(() => {
      this.flush_scheduled = false
      const feeds = [...this.pending_feeds]
      this.pending_feeds.clear()
      for (const name of feeds) void this.flush_feed(name)
    })
  }

  private async flush_feed(feed: string): Promise<void> {
    if (this.disposed) return
    const batch: FeedQueryItem[] = []
    const id_to_key = new Map<string, string>()
    const unaskable = new Map<string, FeedQueryResult>()
    let idx = 0
    for (const { q } of this.mounted.values()) {
      if (q.feed !== feed) continue
      if (this.current(feed, q.key)) continue
      const item: FeedQueryItem = { id: `q${idx++}`, sql: q.sql, params: q.params }
      if (queries_envelope_bytes + item_wire_bytes(item) > feed_body_bytes_max) {
        unaskable.set(q.key, { ok: false, error: query_unaskable_error })
        continue
      }
      id_to_key.set(item.id, q.key)
      batch.push(item)
    }
    if (unaskable.size > 0) this.show_unaskable(unaskable)
    if (batch.length === 0) {
      this.clear_retry(feed)
      return
    }

    try {
      const found = new Map<string, { result: FeedQueryResult; mark: FeedMark }>()
      for (const chunk of body_chunks(batch)) {
        const res = await page_write(feed_query_url(feed), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ queries: chunk }),
        })
        if (this.disposed) return reply_unused(res)
        if (!res.ok) {
          reply_unused(res)
          this.failed_request(feed)
          return
        }
        const payload = (await res.json()) as FeedBatchResponse
        const mark = mark_of(payload)
        const newest = this.newest.get(feed)
        if (!newest || (mark.epoch === newest.epoch && mark.rev >= newest.rev)) {
          this.newest.set(feed, mark)
        }
        for (const [wire_id, result] of Object.entries(payload.results)) {
          const key = id_to_key.get(wire_id)
          if (key) found.set(key, { result, mark })
        }
      }
      // Another batch may have answered since this one was asked: add to what is there now, but
      // for what it answered of a newer state.
      const next_results = new Map(this.results.get())
      const newest = this.newest.get(feed)
      for (const [key, { result, mark }] of found) {
        if (newest !== undefined && mark.epoch !== newest.epoch) continue
        const prior = next_results.get(key)
        if (!result.ok && prior?.ok) continue
        const fetched = this.fetched.get(key)
        if (fetched?.epoch === mark.epoch && mark.rev < fetched.rev) continue
        next_results.set(key, result)
        this.fetched.set(key, mark)
      }
      this.results.set(next_results)
      write_cache(this.session, next_results)
      this.request_answered(feed)
    } catch {
      // Offline: keep cached query results visible.
      this.failed_request(feed)
    }
  }
}

function glide_to_box(editor: Editor, bounds: Box, pad_px: number): void {
  if (![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite)) return
  const { w, h } = editor.getViewportScreenBounds()
  const left_pad = Math.max(pad_px, 84)
  const right_pad = pad_px
  const top_pad = 84
  const bot_pad = 80
  const usable_w = Math.max(200, w - left_pad - right_pad)
  const usable_h = Math.max(200, h - top_pad - bot_pad)
  const z = Math.max(0.25, Math.min(1.32, usable_w / bounds.w, usable_h / bounds.h))
  const x = -bounds.x + (left_pad + (usable_w - bounds.w * z) / 2) / z
  const y = -bounds.y + (top_pad + (usable_h - bounds.h * z) / 2) / z
  if (![x, y, z].every(Number.isFinite) || !(z > 0)) return
  camera_glide(editor, new Vec(x, y, z))
}

export const DataFeedContext = createContext<DataFeedStore | null>(null)

export function use_data_feed(): DataFeedStore | null {
  return useContext(DataFeedContext)
}

export function feed_problem(result: FeedQueryResult | null | undefined): string {
  if (!result || result.ok) return ''
  const end = /[.!?]$/.test(result.error) ? '' : '.'
  return `This could not be read: ${result.error}${end} Check the feed.`
}

export function FeedProblem(props: { result: FeedQueryResult | null | undefined }) {
  const said = feed_problem(props.result)
  return said ? (
    <p
      style={{
        margin: 0,
        color: 'var(--rose)',
        font: 'var(--text-small)',
        overflowWrap: 'anywhere',
      }}
    >
      {said}
    </p>
  ) : null
}

// React hook for any widget/bound shape to subscribe to one read-only SQLite query.
export function use_feed_query(
  store: DataFeedStore | null,
  feed: string | null,
  sql: string | undefined,
  static_params?: Readonly<Record<string, SqlValue>>,
): FeedQueryResult | null {
  const needed = useMemo(() => (sql ? sql_param_names(sql) : []), [sql])
  const resolved = useValue(
    'feed query params',
    () => {
      if (!store || !sql) return null
      const st = store.state.get()
      const out = Object.create(null) as Record<string, SqlValue>
      for (const name of needed) {
        if (static_params && Object.prototype.hasOwnProperty.call(static_params, name)) {
          out[name] = static_params[name]!
        } else if (Object.prototype.hasOwnProperty.call(st, name)) {
          out[name] = st[name]!
        } else {
          out[name] = null
        }
      }
      return out
    },
    [store, sql, needed, static_params],
  )

  const query_key = useMemo(() => {
    if (!feed || !sql || !resolved) return null
    return stable_key(feed, sql, resolved)
  }, [feed, sql, resolved])

  useEffect(() => {
    if (!store || !feed || !sql || !resolved) return
    const { unregister } = store.register(feed, sql, resolved)
    return unregister
  }, [store, feed, sql, query_key])

  return useValue(
    'feed query result',
    () => (store && feed && query_key ? store.result_for(feed, query_key) : null),
    [store, feed, query_key],
  )
}

export function DataFeedProvider(props: {
  session: string
  editor: Editor | null
  children: ReactNode
}) {
  const { session, editor, children } = props
  const store = useMemo(() => new DataFeedStore(session), [session])

  useEffect(() => {
    store.attach(editor)
  }, [store, editor])

  useEffect(() => () => store.dispose(), [store])

  useEffect(() => {
    const on_key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || store.history.get().length === 0) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      store.back()
    }
    window.addEventListener('keydown', on_key)
    return () => window.removeEventListener('keydown', on_key)
  }, [store])

  return <DataFeedContext.Provider value={store}>{children}</DataFeedContext.Provider>
}
