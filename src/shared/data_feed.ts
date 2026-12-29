// Domain-agnostic canvas data feed and declarative widget schemas.
// Feeds are read-only SQLite databases watched on the host; shapes bind to parameterized
// read-only SELECT queries evaluated against local per-viewer state.

import { assert } from './assert'

export const feed_api_prefix = '/api/feeds/'
export const feed_name_pattern = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const feed_batch_max = 48
export const feed_rows_max = 200
export const feed_sql_bytes_max = 4096
export const feed_body_bytes_max = 128 * 1024

export type SqlValue = string | number | null
export type SqlRow = Readonly<Record<string, SqlValue>>

export type FeedQueryItem = {
  readonly id: string
  readonly sql: string
  readonly params?: Readonly<Record<string, SqlValue>>
}

export type FeedBatchRequest = {
  readonly queries: readonly FeedQueryItem[]
}

export type FeedQueryResult =
  | { readonly ok: true; readonly rows: readonly SqlRow[] }
  | { readonly ok: false; readonly error: string }

export type FeedBatchResponse = {
  readonly feed: string
  readonly epoch?: string
  readonly rev: number
  readonly updated_ms: number
  readonly results: Readonly<Record<string, FeedQueryResult>>
}

export type FeedPingEvent = {
  readonly feed: string
  readonly epoch?: string
  readonly rev: number
  readonly updated_ms: number
}

export type ViewAnchorMeta = {
  readonly id: string
  readonly label: string
  readonly order: number
  // The page's first screen: framed on opening and by its own word, in place of everything.
  readonly home: boolean
}

export type SwitchOption = {
  readonly value: string
  readonly label: string
  readonly reset?: Readonly<Record<string, string>>
}

export type ControlDef = {
  readonly key: string
  readonly options?: readonly SwitchOption[]
  readonly options_sql?: string
  readonly reset?: Readonly<Record<string, string>>
}

export const widget_kind_list = [
  'header',
  'callout',
  'metrics',
  'meters',
  'list',
  'detail',
  'bars',
  'table',
  'plot',
  'dials',
  'track',
  'code',
  'leaf',
] as const
export type WidgetKind = (typeof widget_kind_list)[number]

export const plot_form_list = ['line', 'scatter', 'columns', 'heat', 'spans'] as const
export type PlotForm = (typeof plot_form_list)[number]
export const plot_scale_list = ['linear', 'sqrt', 'log', 'time'] as const
export type PlotScale = (typeof plot_scale_list)[number]
export const plot_unit_list = ['count', 'percent', 'usd'] as const
export type PlotUnit = (typeof plot_unit_list)[number]
export const widget_scale_min = 0.5
export const widget_scale_max = 4

export type PlotMeta = {
  readonly form?: PlotForm
  readonly title_sql?: string
  readonly x_label?: string
  readonly y_label?: string
  readonly x_scale?: PlotScale
  readonly y_scale?: PlotScale
  readonly x_unit?: PlotUnit
  readonly y_unit?: PlotUnit
  // Two lines' names, the upper first: the room between them is shaded.
  readonly between?: readonly [string, string]
  readonly step?: boolean
}

export type DataWidgetMeta = PlotMeta & {
  readonly kind: WidgetKind
  readonly feed: string
  readonly sql?: string
  readonly footer_sql?: string
  readonly params?: Readonly<Record<string, SqlValue>>
  readonly title?: string
  readonly subtitle?: string
  readonly controls?: readonly ControlDef[]
  readonly select_key?: string
  readonly passive?: boolean
  // Everything in the widget drawn this many times its size.
  readonly scale?: number
}

export type DataBoundMeta = {
  readonly feed: string
  readonly sql: string
  readonly params?: Readonly<Record<string, SqlValue>>
  readonly select_key?: string
  readonly select_value?: string
  readonly tap_set?: Readonly<Record<string, string>>
  readonly go_view?: string
  // Everything in the stone drawn this many times its size.
  readonly scale?: number
}

const forbidden_statement_words = new Set([
  'insert', 'update', 'delete', 'drop', 'alter', 'create', 'replace',
  'attach', 'detach', 'pragma', 'vacuum', 'reindex', 'load_extension',
])

const utf8_encoder = new TextEncoder()

export function feed_name_valid(name: string): boolean {
  assert(typeof name === 'string', 'feed name is a string')
  const ok = feed_name_pattern.test(name)
  assert(!ok || (name.length >= 1 && name.length <= 64), 'valid feed name length bounded')
  return ok
}

export function feed_query_url(name: string): string {
  assert(feed_name_valid(name), 'query url feed name is valid')
  const url = `${feed_api_prefix}${encodeURIComponent(name)}/query`
  assert(url.endsWith('/query'), 'query url ends with /query')
  return url
}

export function feed_stream_url(name: string): string {
  assert(feed_name_valid(name), 'stream url feed name is valid')
  const url = `${feed_api_prefix}${encodeURIComponent(name)}/stream`
  assert(url.endsWith('/stream'), 'stream url ends with /stream')
  return url
}

export const feed_streams_max = feed_batch_max

export function feed_streams_url(names: readonly string[]): string {
  const list: string[] = []
  for (const name of new Set(names)) {
    assert(feed_name_valid(name), 'a stream names its feeds validly')
    list.push(encodeURIComponent(name))
  }
  assert(list.length > 0 && list.length <= feed_streams_max, 'a stream names one to its bound')
  return `${feed_api_prefix}stream?names=${list.join(',')}`
}

function scan_quoted(
  sql: string,
  start: number,
  quote: "'" | '"' | '`' | '[',
): { text: string; next: number } {
  assert(sql[start] === quote, 'quoted token starts with quote char')
  const close = quote === '[' ? ']' : quote
  let text = quote
  let i = start + 1
  while (i < sql.length) {
    const c = sql[i]!
    text += c
    i += 1
    if (c === close) {
      if (quote !== '[' && sql[i] === close) {
        text += close
        i += 1
      } else {
        break
      }
    }
  }
  assert(i > start, 'quoted scan advances')
  return { text, next: i }
}

function skip_comment(sql: string, start: number): number {
  assert(start >= 0 && start < sql.length, 'comment index in bounds')
  const ch = sql[start]
  const next = sql[start + 1]
  if (ch === '-' && next === '-') {
    let i = start + 2
    while (i < sql.length && sql[i] !== '\n') i += 1
    assert(i >= start + 2, 'line comment scan advances')
    return i
  }
  if (ch === '/' && next === '*') {
    let i = start + 2
    while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
    assert(i >= start + 2, 'block comment scan advances')
    return Math.min(sql.length, i + 2)
  }
  return start
}

function sql_word_char(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 36 ||
    code === 95 ||
    code >= 0x80
  )
}

export function sql_param_name_end(sql: string, start: number): number {
  assert(start >= 0 && start <= sql.length, 'parameter scan starts in bounds')
  let i = start
  while (i < sql.length) {
    const ch = sql[i]!
    if (ch === ':' && sql[i + 1] === ':') {
      i += 2
      continue
    }
    if (!sql_word_char(ch)) break
    i += 1
  }
  if (i > start && sql[i] === '(') {
    let j = i + 1
    while (j < sql.length) {
      const ch = sql[j]!
      if (ch === ')' || ch === '\0' || /[ \t\n\v\f\r]/.test(ch)) break
      j += 1
    }
    if (sql[j] === ')') return j + 1
  }
  return i
}

function sql_tokens(clean: string): string[] {
  const tokens: string[] = []
  let i = 0
  while (i < clean.length) {
    const ch = clean[i]!
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      tokens.push('@')
      i += 2
    } else if (sql_word_char(ch)) {
      let end = i + 1
      while (end < clean.length && sql_word_char(clean[end]!)) end += 1
      tokens.push(clean.slice(i, end).toLowerCase())
      i = end
    } else {
      if (!/\s/.test(ch)) tokens.push(ch)
      i += 1
    }
  }
  return tokens
}

function sql_matching_paren(tokens: readonly string[], open: number): number {
  let depth = 0
  for (let i = open; i < tokens.length; i += 1) {
    if (tokens[i] === '(') depth += 1
    else if (tokens[i] === ')' && --depth === 0) return i
  }
  return -1
}

function sql_scan_with(
  tokens: readonly string[],
  start: number,
  cte_columns: Set<number>,
): number {
  let i = start + 1
  if (tokens[i] === 'recursive') i += 1
  while (i < tokens.length) {
    const name = i
    const token = tokens[name]!
    if (token !== '@' && !sql_word_char(token[0]!)) return -1
    i += 1
    let columns = false
    if (tokens[i] === '(') {
      columns = true
      const close = sql_matching_paren(tokens, i)
      if (close < 0) return -1
      i = close + 1
    }
    if (tokens[i] !== 'as') return -1
    i += 1
    if (tokens[i] === 'not') i += 1
    if (tokens[i] === 'materialized') i += 1
    if (tokens[i] !== '(') return -1
    const close = sql_matching_paren(tokens, i)
    if (close < 0) return -1
    i = close + 1
    if (columns) cte_columns.add(name)
    if (tokens[i] !== ',') return i
    i += 1
  }
  return tokens.length
}

function sql_tokens_problem(tokens: readonly string[]): string | null {
  const allowed = new Set<number>()
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] !== 'with' || (i > 0 && tokens[i - 1] !== '(')) continue
    const end = sql_scan_with(tokens, i, allowed)
    const word = end < 0 ? undefined : tokens[end]
    if (word !== undefined && forbidden_statement_words.has(word)) {
      return 'Disallowed SQL keyword in read-only feed query.'
    }
  }
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i] !== 'cast' || tokens[i + 1] !== '(') continue
    const close = sql_matching_paren(tokens, i + 1)
    if (close < 0) continue
    let depth = 0
    for (let j = i + 2; j < close; j += 1) {
      if (tokens[j] === '(') depth += 1
      else if (tokens[j] === ')') depth -= 1
      else if (tokens[j] === 'as' && depth === 0) {
        for (let k = j + 1; k < close; k += 1) allowed.add(k)
        break
      }
    }
  }
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i] !== 'load_extension' || tokens[i + 1] !== '(') continue
    if (!allowed.has(i)) return 'Disallowed SQL keyword in read-only feed query.'
  }
  assert(tokens.length > 0, 'validated token list')
  return null
}

export type CompiledSql =
  | { ok: true; sql: string; args: SqlValue[]; param_names: readonly string[] }
  | { ok: false; error: string }

// Validates a read-only SELECT/WITH statement and converts named `:param` tokens outside
// quoted literals into positional `?` bindings so it works on Bun, Node, and validation paths.
export function compile_readonly_sql(
  raw_sql: string,
  params: Readonly<Record<string, SqlValue>> = {},
): CompiledSql {
  assert(feed_sql_bytes_max > 0, 'sql byte bound is positive')
  if (typeof raw_sql !== 'string') return { ok: false, error: 'SQL must be a string.' }
  if (utf8_encoder.encode(raw_sql).byteLength > feed_sql_bytes_max) {
    return { ok: false, error: `SQL query exceeds ${feed_sql_bytes_max} byte limit.` }
  }

  let out = ''
  let clean = ''
  const args: SqlValue[] = []
  const param_names: string[] = []
  let i = 0
  const n = raw_sql.length

  while (i < n) {
    const ch = raw_sql[i]!
    const after_comment = skip_comment(raw_sql, i)
    if (after_comment > i) {
      out += ' '
      clean += ' '
      i = after_comment
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const q = scan_quoted(raw_sql, i, ch)
      out += q.text
      clean += ch === "'" ? "''" : ch === '"' ? '""' : ch === '`' ? '``' : '[]'
      i = q.next
      continue
    }
    if (ch === ';') {
      return { ok: false, error: 'Multiple statements (or trailing semicolons) are not allowed.' }
    }
    if (ch === ':' && i + 1 < n) {
      const end = sql_param_name_end(raw_sql, i + 1)
      if (end > i + 1) {
        const key = raw_sql.slice(i + 1, end)
        param_names.push(key)
        const val = Object.prototype.hasOwnProperty.call(params, key) ? params[key]! : null
        args.push(val === undefined ? null : val)
        out += '?'
        clean += '?'
        i = end
        continue
      }
    }
    out += ch
    clean += ch
    i += 1
  }

  const tokens = sql_tokens(clean)
  if (tokens[0] !== 'select' && tokens[0] !== 'with') {
    return { ok: false, error: 'Only read-only SELECT or WITH queries are allowed.' }
  }
  const problem = sql_tokens_problem(tokens)
  if (problem !== null) return { ok: false, error: problem }
  assert(args.length === param_names.length, 'bound arg count matches param count')
  return { ok: true, sql: out.trim(), args, param_names }
}

export function view_anchor_read(meta: unknown): ViewAnchorMeta | null {
  assert(meta !== undefined || meta === undefined, 'meta argument accepted')
  if (!is_plain_object(meta)) return null
  const v = meta.view_anchor
  if (!is_plain_object(v)) return null
  if (typeof v.id !== 'string' || typeof v.label !== 'string') return null
  const order = typeof v.order === 'number' && Number.isFinite(v.order) ? v.order : 99
  assert(Number.isFinite(order), 'view anchor order is finite')
  return { id: v.id, label: v.label, order, home: v.home === true }
}

export function state_defaults_read(meta: unknown): Readonly<Record<string, string>> | null {
  assert(meta !== undefined || meta === undefined, 'meta argument accepted')
  if (!is_plain_object(meta)) return null
  const d = meta.state_defaults
  if (!is_plain_object(d)) return null
  const out = Object.create(null) as Record<string, string>
  for (const [k, v] of Object.entries(d)) {
    if (typeof v === 'string' || typeof v === 'number') out[k] = String(v)
  }
  assert(Object.keys(out).length <= Object.keys(d).length, 'defaults subset of raw keys')
  return Object.keys(out).length > 0 ? out : null
}

const widget_kinds = new Set<string>(widget_kind_list)
const plot_form_names = new Set<string>(plot_form_list)

export function data_widget_read(meta: unknown): DataWidgetMeta | null {
  assert(widget_kinds.size === widget_kind_list.length, 'widget kind set matches list')
  if (!is_plain_object(meta)) return null
  const w = meta.widget
  if (!is_plain_object(w)) return null
  if (typeof w.kind !== 'string' || !widget_kinds.has(w.kind)) return null
  if (typeof w.feed !== 'string' || !feed_name_valid(w.feed)) return null
  if (widget_problem(w) !== null) return null
  assert(widget_kinds.has(w.kind), 'returned widget kind is valid')
  return w as unknown as DataWidgetMeta
}

// A block made for a newer app than this one: a widget of a kind, or a plot of a form, that this
// app has no name for. It cannot be drawn here, and must say so.
export function data_widget_newer(meta: unknown): boolean {
  assert(plot_form_list.length > 0, 'plots have forms')
  if (!is_plain_object(meta) || !is_plain_object(meta.widget)) return false
  const { kind, feed, form } = meta.widget
  if (typeof kind !== 'string' || typeof feed !== 'string' || !feed_name_valid(feed)) return false
  if (!widget_kinds.has(kind)) return true
  return kind === 'plot' && typeof form === 'string' && !plot_form_names.has(form)
}

export function data_bound_read(meta: unknown): DataBoundMeta | null {
  assert(feed_name_pattern instanceof RegExp, 'feed name pattern initialized')
  if (!is_plain_object(meta)) return null
  const b = meta.bind
  if (!is_plain_object(b)) return null
  if (typeof b.feed !== 'string' || !feed_name_valid(b.feed)) return null
  if (typeof b.sql !== 'string' || b.sql.trim() === '') return null
  if (bind_problem(b) !== null) return null
  assert(b.sql.trim().length > 0, 'bound sql is non-empty')
  return b as unknown as DataBoundMeta
}

function is_plain_object(v: unknown): v is Record<string, unknown> {
  const ok = typeof v === 'object' && v !== null && !Array.isArray(v)
  assert(!ok || typeof v === 'object', 'plain object check is sound')
  return ok
}

function params_problem(value: unknown, label: string): string | null {
  assert(label.length > 0, 'error label is non-empty')
  if (value === undefined) return null
  if (!is_plain_object(value)) return `${label} must be an object`
  for (const [k, v] of Object.entries(value)) {
    if (k.length === 0 || k.length > 64) return `${label}.${k} key must be 1 to 64 characters`
    if (v !== null && typeof v !== 'string' && typeof v !== 'number') {
      return `${label}.${k} must be a string, number, or null`
    }
    if (typeof v === 'number' && !Number.isFinite(v)) {
      return `${label}.${k} must be a finite number`
    }
  }
  assert(is_plain_object(value), 'validated params object')
  return null
}

function string_map_problem(value: unknown, label: string): string | null {
  assert(label.length > 0, 'error label is non-empty')
  if (value === undefined) return null
  if (!is_plain_object(value)) return `${label} must be an object`
  for (const [k, v] of Object.entries(value)) {
    if (k.length === 0 || k.length > 64) return `${label}.${k} key must be 1 to 64 characters`
    if (typeof v !== 'string' && typeof v !== 'number') {
      return `${label}.${k} must be a string`
    }
  }
  assert(is_plain_object(value), 'validated string map')
  return null
}

function controls_problem(value: unknown): string | null {
  assert(value !== undefined || value === undefined, 'controls argument accepted')
  if (value === undefined) return null
  if (!Array.isArray(value)) return 'meta.widget.controls must be an array'
  if (value.length > 8) return 'meta.widget.controls supports at most 8 controls'
  for (let i = 0; i < value.length; i += 1) {
    const err = single_control_problem(value[i], `meta.widget.controls[${i}]`)
    if (err) return err
  }
  assert(value.length <= 8, 'controls length bounded')
  return null
}

function single_control_problem(c: unknown, prefix: string): string | null {
  assert(prefix.startsWith('meta.widget.controls['), 'control prefix formatted')
  if (!is_plain_object(c)) return `${prefix} must be an object`
  if (typeof c.key !== 'string' || c.key.trim() === '') {
    return `${prefix}.key must be a non-empty string`
  }
  const has_opts = c.options !== undefined
  const has_sql = c.options_sql !== undefined
  if (!has_opts && !has_sql) return `${prefix} must set options or options_sql`
  if (has_opts) {
    if (!Array.isArray(c.options) || c.options.length === 0) {
      return `${prefix}.options must be a non-empty array`
    }
    for (let j = 0; j < c.options.length; j += 1) {
      const o = c.options[j]
      if (!is_plain_object(o) || typeof o.value !== 'string' || typeof o.label !== 'string') {
        return `${prefix}.options[${j}] must have string value and label`
      }
      const rp = string_map_problem(o.reset, `${prefix}.options[${j}].reset`)
      if (rp) return rp
    }
  }
  if (has_sql) {
    if (typeof c.options_sql !== 'string') return `${prefix}.options_sql must be a string`
    const compiled = compile_readonly_sql(c.options_sql)
    if (!compiled.ok) return `${prefix}.options_sql: ${compiled.error}`
  }
  assert(has_opts || has_sql, 'control provides options or sql')
  return string_map_problem(c.reset, `${prefix}.reset`)
}

function one_of_problem(value: unknown, list: readonly string[], label: string): string | null {
  assert(list.length > 0, 'a choice has options')
  assert(label.length > 0, 'a choice has a name')
  if (value === undefined || (typeof value === 'string' && list.includes(value))) return null
  return `${label} must be one of: ${list.join(', ')}`
}

function plot_problem(raw: Record<string, unknown>): string | null {
  assert(raw.kind === 'plot', 'only a plot is read as one')
  if (raw.form === undefined) return `meta.widget.form must be one of: ${plot_form_list.join(', ')}`
  const choices: [string, readonly string[]][] = [
    ['form', plot_form_list],
    ['x_scale', plot_scale_list],
    ['y_scale', plot_scale_list.filter((each) => each !== 'time')],
    ['x_unit', plot_unit_list],
    ['y_unit', plot_unit_list],
  ]
  for (const [key, list] of choices) {
    const problem = one_of_problem(raw[key], list, `meta.widget.${key}`)
    if (problem) return problem
  }
  for (const key of ['x_label', 'y_label']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string')
      return `meta.widget.${key} must be a string`
  }
  if (raw.title_sql !== undefined) {
    if (typeof raw.title_sql !== 'string') return 'meta.widget.title_sql must be a string'
    const compiled = compile_readonly_sql(raw.title_sql)
    if (!compiled.ok) return `meta.widget.title_sql: ${compiled.error}`
  }
  if (raw.step !== undefined && typeof raw.step !== 'boolean')
    return 'meta.widget.step must be a boolean'
  const pair = raw.between
  const paired =
    Array.isArray(pair) && pair.length === 2 && pair.every((each) => typeof each === 'string')
  if (pair !== undefined && !paired) return 'meta.widget.between must name two series'
  assert(typeof raw.form === 'string', 'a sound plot names its form')
  return null
}

function scale_problem(scale: unknown, label: string): string | null {
  assert(label.length > 0, 'a scale has a name')
  assert(widget_scale_min < widget_scale_max, 'scales have a range')
  if (scale === undefined) return null
  const fits = typeof scale === 'number' && scale >= widget_scale_min && scale <= widget_scale_max
  return fits ? null : `${label} must be a number from ${widget_scale_min} to ${widget_scale_max}`
}

function widget_problem(raw: unknown): string | null {
  assert(raw !== undefined, 'widget value provided')
  if (!is_plain_object(raw)) return 'meta.widget must be an object'
  if (typeof raw.kind !== 'string' || !widget_kinds.has(raw.kind)) {
    return `meta.widget.kind must be one of: ${widget_kind_list.join(', ')}`
  }
  if (typeof raw.feed !== 'string' || !feed_name_valid(raw.feed)) {
    return 'meta.widget.feed must match ^[a-z0-9][a-z0-9_-]{0,63}$'
  }
  if (raw.sql !== undefined) {
    if (typeof raw.sql !== 'string') return 'meta.widget.sql must be a string'
    const compiled = compile_readonly_sql(raw.sql)
    if (!compiled.ok) return `meta.widget.sql: ${compiled.error}`
  } else if (raw.kind !== 'header' || typeof raw.title !== 'string') {
    return `meta.widget.sql is required for kind "${raw.kind}"`
  }
  if (raw.footer_sql !== undefined) {
    if (typeof raw.footer_sql !== 'string') return 'meta.widget.footer_sql must be a string'
    const compiled = compile_readonly_sql(raw.footer_sql)
    if (!compiled.ok) return `meta.widget.footer_sql: ${compiled.error}`
  }
  const pp = params_problem(raw.params, 'meta.widget.params')
  if (pp) return pp
  const cp = controls_problem(raw.controls)
  if (cp) return cp
  if (raw.select_key !== undefined && typeof raw.select_key !== 'string') {
    return 'meta.widget.select_key must be a string'
  }
  if (raw.passive !== undefined && typeof raw.passive !== 'boolean') {
    return 'meta.widget.passive must be a boolean'
  }
  for (const key of ['title', 'subtitle']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string')
      return `meta.widget.${key} must be a string`
  }
  const sp = scale_problem(raw.scale, 'meta.widget.scale')
  if (sp) return sp
  if (raw.kind === 'plot') {
    const problem = plot_problem(raw)
    if (problem) return problem
  }
  assert(widget_kinds.has(raw.kind), 'validated widget kind')
  return null
}

function bind_problem(raw: unknown): string | null {
  assert(raw !== undefined, 'bind value provided')
  if (!is_plain_object(raw)) return 'meta.bind must be an object'
  if (typeof raw.feed !== 'string' || !feed_name_valid(raw.feed)) {
    return 'meta.bind.feed must match ^[a-z0-9][a-z0-9_-]{0,63}$'
  }
  if (typeof raw.sql !== 'string' || raw.sql.trim() === '') {
    return 'meta.bind.sql must be a non-empty SQL query'
  }
  const compiled = compile_readonly_sql(raw.sql)
  if (!compiled.ok) return `meta.bind.sql: ${compiled.error}`
  const pp = params_problem(raw.params, 'meta.bind.params')
  if (pp) return pp
  const tp = string_map_problem(raw.tap_set, 'meta.bind.tap_set')
  if (tp) return tp
  if (raw.select_key !== undefined && typeof raw.select_key !== 'string') {
    return 'meta.bind.select_key must be a string'
  }
  if (raw.select_value !== undefined && typeof raw.select_value !== 'string') {
    return 'meta.bind.select_value must be a string'
  }
  if (raw.go_view !== undefined && typeof raw.go_view !== 'string') {
    return 'meta.bind.go_view must be a string'
  }
  const sp = scale_problem(raw.scale, 'meta.bind.scale')
  if (sp) return sp
  assert(feed_name_valid(raw.feed), 'validated bind feed')
  return null
}

function view_anchor_problem(raw: unknown): string | null {
  assert(raw !== undefined, 'view_anchor value provided')
  if (!is_plain_object(raw)) return 'meta.view_anchor must be an object'
  if (typeof raw.id !== 'string' || raw.id.trim() === '' || raw.id.length > 64) {
    return 'meta.view_anchor.id must be 1 to 64 characters'
  }
  if (raw.id === 'all') {
    return 'meta.view_anchor.id cannot be "all" (reserved for overview framing)'
  }
  if (typeof raw.label !== 'string' || raw.label.trim() === '' || raw.label.length > 64) {
    return 'meta.view_anchor.label must be 1 to 64 characters'
  }
  if (raw.order !== undefined && (typeof raw.order !== 'number' || !Number.isFinite(raw.order))) {
    return 'meta.view_anchor.order must be a finite number'
  }
  if (raw.home !== undefined && typeof raw.home !== 'boolean') {
    return 'meta.view_anchor.home must be a boolean'
  }
  assert(raw.id !== 'all', 'view anchor id is not reserved')
  return null
}

// Strict validation for `whiteboard-edit` / `--dry-run`, matching `sketch_check` ergonomics.
export function data_meta_problem(meta: unknown): string | null {
  assert(meta !== undefined || meta === undefined, 'meta argument accepted')
  if (!is_plain_object(meta)) return null
  if (meta.widget !== undefined && meta.bind !== undefined) {
    return 'a shape cannot carry both meta.widget and meta.bind'
  }
  if (meta.widget !== undefined) {
    const err = widget_problem(meta.widget)
    if (err) return err
  }
  if (meta.bind !== undefined) {
    const err = bind_problem(meta.bind)
    if (err) return err
  }
  if (meta.view_anchor !== undefined) {
    const err = view_anchor_problem(meta.view_anchor)
    if (err) return err
  }
  if (meta.state_defaults !== undefined) {
    const dp = string_map_problem(meta.state_defaults, 'meta.state_defaults')
    if (dp) return dp
  }
  assert(!(meta.widget !== undefined && meta.bind !== undefined), 'widget and bind are exclusive')
  return null
}
