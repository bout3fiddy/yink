// Generic HTTP routes for read-only SQLite canvas feeds:
//   POST /api/feeds/:name/query   — batched parameterized read-only SELECTs
//   GET  /api/feeds/:name/stream  — SSE `{ feed, rev, updated_ms }` change pings

import { assert } from '../shared/assert'
import {
  feed_api_prefix,
  feed_batch_max,
  feed_body_bytes_max,
  feed_name_valid,
  feed_streams_max,
  type FeedBatchRequest,
  type FeedPingEvent,
  type FeedQueryItem,
  type SqlValue,
} from '../shared/data_feed'
import { time_real, type Time, type TimerHandle } from '../shared/time'
import { body_grant, body_reader, body_revoked, json_error } from './http_body'
import type { SqliteFeedStore } from './sqlite_feed'

const query_body_bytes_max = feed_body_bytes_max
const keepalive_ms = 5_000

export function is_feed_path(pathname: string): boolean {
  assert(typeof pathname === 'string', 'pathname is a string')
  const matched = pathname.startsWith(feed_api_prefix)
  assert(!matched || pathname.length >= feed_api_prefix.length, 'prefix matches length')
  return matched
}

function parse_feed_path(
  pathname: string,
): { name: string; action: 'query' | 'stream' } | null {
  assert(typeof pathname === 'string', 'pathname is a string')
  if (!pathname.startsWith(feed_api_prefix)) return null
  const rest = pathname.slice(feed_api_prefix.length)
  const parts = rest.split('/')
  if (parts.length !== 2) return null
  const [name, action] = parts
  if (!name || !feed_name_valid(name)) return null
  if (action !== 'query' && action !== 'stream') return null
  assert(feed_name_valid(name), 'parsed feed name is valid')
  return { name, action }
}

function feed_streams_parse(query: URLSearchParams): readonly string[] | null {
  assert(query instanceof URLSearchParams, 'stream names come as query parameters')
  const said = query.get('names')
  if (said === null) return null
  const names = [...new Set(said.split(','))]
  if (names.length === 0 || names.length > feed_streams_max) return null
  for (const name of names) if (!feed_name_valid(name)) return null
  assert(names.length > 0 && names.length <= feed_streams_max, 'checked stream names fit')
  assert(new Set(names).size === names.length, 'checked stream names are unique')
  return names
}

function parse_batch(body: unknown): FeedQueryItem[] | null {
  assert(feed_batch_max > 0, 'batch limit is positive')
  if (!body || typeof body !== 'object') return null
  const queries = (body as Partial<FeedBatchRequest>).queries
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > feed_batch_max) {
    return null
  }
  const out: FeedQueryItem[] = []
  for (const item of queries) {
    if (!item || typeof item !== 'object') return null
    const obj = item as Record<string, unknown>
    if (typeof obj.id !== 'string' || obj.id.length === 0 || obj.id.length > 128) return null
    if (typeof obj.sql !== 'string' || obj.sql.trim() === '') return null
    const params = Object.create(null) as Record<string, SqlValue>
    if (obj.params !== undefined) {
      if (!obj.params || typeof obj.params !== 'object' || Array.isArray(obj.params)) return null
      for (const [k, v] of Object.entries(obj.params as Record<string, unknown>)) {
        if (v !== null && typeof v !== 'string' && typeof v !== 'number') return null
        if (typeof v === 'number' && !Number.isFinite(v)) return null
        params[k] = v
      }
    }
    out.push({ id: obj.id, sql: obj.sql, params })
  }
  assert(out.length === queries.length, 'every query item validated')
  return out
}

const feed_streams_kept = new WeakMap<SqliteFeedStore, Set<symbol>>()
const feed_streams_kept_max = 4

const streams_kept = (store: SqliteFeedStore): Set<symbol> => {
  let kept = feed_streams_kept.get(store)
  if (kept === undefined) {
    kept = new Set()
    feed_streams_kept.set(store, kept)
  }
  return kept
}

// The line one feed's ping goes out as.
const event = (payload: FeedPingEvent) =>
  `id: ${payload.rev}\nevent: rev\ndata: ${JSON.stringify(payload)}\n\n`

const feed_stream_open = (
  request: Request,
  names: readonly string[],
  store: SqliteFeedStore,
  time: Time,
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder()
  const kept_of = streams_kept(store)
  let kept = kept_of.size < feed_streams_kept_max ? Symbol('streams kept') : null
  let unsubscribe: readonly (() => void)[] = []
  let keepalive: TimerHandle | null = null
  let detach: (() => void) | null = null
  let stop: (() => void) | null = null
  let send: ((line: string) => void) | null = null
  const pending = new Map<string, FeedPingEvent>()
  let closed = false
  assert(keepalive_ms > 0, 'keepalive interval is positive')
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return
        closed = true
        pending.clear()
        detach?.()
        detach = null
        for (const off of unsubscribe) off()
        unsubscribe = []
        if (kept !== null) kept_of.delete(kept)
        kept = null
        if (keepalive !== null) time.timeout_clear(keepalive)
        keepalive = null
        const released = unsubscribe.length === 0 && keepalive === null && pending.size === 0
        assert(released, 'stream resources are released')
        try { controller.close() } catch {}
      }
      stop = close
      send = (line) => {
        try { controller.enqueue(encoder.encode(line)) } catch { close() }
      }
      const stalled = () => controller.desiredSize !== null && controller.desiredSize <= 0
      const push = (payload: FeedPingEvent) => {
        if (closed) return
        assert(names.includes(payload.feed), 'a push says one of a stream feeds')
        if (kept === null || !stalled()) send?.(event(payload))
        else pending.set(payload.feed, payload)
      }
      const ping = () => {
        keepalive = null
        if (closed) return
        if (!stalled()) send?.(`: ping ${time.now_ms()}\n\n`)
        if (!closed) keepalive = time.timeout_set(ping, keepalive_ms, true)
      }
      if (kept !== null) kept_of.add(kept)
      for (const name of names) push(store.ping_of(name))
      if (closed) return
      if (kept === null) return close()
      unsubscribe = names.map((name) => store.subscribe(name, push))
      keepalive = time.timeout_set(ping, keepalive_ms, true)
      detach = body_grant(request)?.own(close) ?? null
    },
    pull() {
      if (closed) return
      for (const payload of pending.values()) {
        pending.delete(payload.feed)
        send?.(event(payload))
      }
    },
    cancel() { stop?.() },
  })
}

function feed_stream_response(
  request: Request,
  names: readonly string[],
  store: SqliteFeedStore,
  time: Time,
): Response {
  assert(names.length > 0 && names.length <= feed_streams_max, 'a stream names one to its bound')
  assert(names.every((name) => feed_name_valid(name)), 'a stream names valid feeds')
  const stream = feed_stream_open(request, names, store, time)
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  })
}

type FeedQueryBody =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly response: Response }

const query_too_large = () =>
  json_error(413, 'query_too_large', 'Query batch exceeds size limit.')

async function feed_query_body(request: Request): Promise<FeedQueryBody> {
  assert(query_body_bytes_max > 0, 'query body has a positive byte bound')
  const chunks: Uint8Array[] = []
  let length = 0
  let release = () => {}
  try {
    const body = body_reader(request)
    release = body.release
    const reader = body.reader
    if (reader) {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        length += part.value.byteLength
        if (length > query_body_bytes_max) {
          await reader.cancel().catch(() => {})
          break
        }
        chunks.push(part.value)
      }
    }
  } catch {
    return {
      ok: false,
      response: json_error(400, 'invalid_body', 'Could not read query payload.'),
    }
  } finally {
    release()
  }
  const denied = body_revoked(request)
  if (denied) return { ok: false, response: denied }
  if (length > query_body_bytes_max) return { ok: false, response: query_too_large() }
  assert(length <= query_body_bytes_max, 'query body stays within its byte bound')
  const text = new TextDecoder().decode(
    chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, length),
  )
  if (Buffer.byteLength(text, 'utf8') > query_body_bytes_max) {
    return { ok: false, response: query_too_large() }
  }
  return { ok: true, text }
}

async function feed_query_response(
  request: Request,
  name: string,
  store: SqliteFeedStore,
): Promise<Response> {
  assert(feed_name_valid(name), 'query feed name is valid')
  const body = await feed_query_body(request)
  if (!body.ok) return body.response

  const denied = body_revoked(request)
  if (denied) return denied

  let parsed_json: unknown
  try {
    parsed_json = JSON.parse(body.text)
  } catch {
    return json_error(400, 'invalid_json', 'Expected JSON query batch.')
  }

  const queries = parse_batch(parsed_json)
  if (!queries) {
    return json_error(
      400,
      'invalid_query_batch',
      'Provide 1 to 48 valid read-only SQL queries.',
    )
  }

  const result = store.query_batch(name, queries)
  assert(result.feed === name, 'batch response matches feed name')
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export async function feed_route(
  request: Request,
  url: URL,
  store: SqliteFeedStore | undefined,
  time: Time = time_real,
): Promise<Response> {
  assert(is_feed_path(url.pathname), 'feed_route handles only feed paths')
  if (!store) {
    return json_error(
      503,
      'feeds_unavailable',
      'Data feeds are not enabled on this host.',
    )
  }

  if (url.pathname === `${feed_api_prefix}stream`) {
    if (request.method !== 'GET') {
      return json_error(405, 'method_not_allowed', 'Use GET for feed streams.')
    }
    const names = feed_streams_parse(url.searchParams)
    if (names === null) {
      return json_error(400, 'invalid_feed_names', 'Name one to 48 feeds to follow.')
    }
    return feed_stream_response(request, names, store, time)
  }

  const parsed = parse_feed_path(url.pathname)
  if (!parsed) return json_error(404, 'feed_route_not_found', 'Unknown feed endpoint.')
  assert(parsed.action === 'query' || parsed.action === 'stream', 'known feed action')

  if (parsed.action === 'stream') {
    if (request.method !== 'GET') {
      return json_error(405, 'method_not_allowed', 'Use GET for feed streams.')
    }
    return feed_stream_response(request, [parsed.name], store, time)
  }

  if (request.method !== 'POST') {
    return json_error(405, 'method_not_allowed', 'Use POST for feed queries.')
  }
  return feed_query_response(request, parsed.name, store)
}
