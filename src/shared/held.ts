import { assert } from './assert'
import { path_latest } from './board_latest'
import { path_sessions } from './constants'
import { path_follow } from './follow_state'
import { path_starts } from './starts'
import { path_todos } from './todos'
import { whiteboard_path } from './whiteboard'
import { path_workflows } from './workflows'

export const path_held = '/api/held'

const since_named = (query: URLSearchParams) => (query.get('since') ?? '') !== ''
const held_waits: ReadonlyMap<string, (query: URLSearchParams) => boolean> = new Map([
  [path_follow, since_named],
  [path_todos, since_named],
  [path_sessions, since_named],
  [path_latest, since_named],
  [path_workflows, since_named],
  [path_starts, since_named],
  [`${whiteboard_path}chat`, (query) => query.get('wait') === '1'],
  [`${whiteboard_path}take/now`, (query) => query.get('wait') === '1'],
  [`${whiteboard_path}take/view`, (query) => query.get('wait') === '1'],
])
export const held_paths: readonly string[] = [...held_waits.keys()]

export const held_asks_max = 16
export const held_path_chars_max = 2048
export const held_said_chars_max = held_path_chars_max + 64
export const held_answer_bytes_max = 8 * 1024 * 1024
export const held_type_chars_max = 256

export type HeldSaid =
  | { readonly ask: number; readonly path: string }
  | { readonly gone: number }
  | { readonly ping: true }

export type HeldHead =
  | { readonly answer: number; readonly status: number; readonly type: string }
  | { readonly pong: true }

export type HeldHeard = { readonly head: HeldHead; readonly body: string }

const printable = /^[\x21-\x7e]+$/
const id_valid = (id: unknown): id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0

export function held_path_valid(path: string): boolean {
  assert(typeof path === 'string', 'a question is asked by its path')
  if (path.length > held_path_chars_max || !printable.test(path)) return false
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('#')) return false

  const at = path.indexOf('?')
  const pathname = at < 0 ? path : path.slice(0, at)
  assert(pathname.length <= held_path_chars_max, 'a path is within its bound')
  const waits = held_waits.get(pathname)
  return waits !== undefined && waits(new URLSearchParams(at < 0 ? '' : path.slice(at + 1)))
}

export function held_said_read(text: string): HeldSaid | null {
  assert(typeof text === 'string', 'a page speaks in text')
  if (text.length === 0 || text.length > held_said_chars_max) return null

  const said = json_object(text)
  const keys = said === null ? [] : Object.keys(said)
  assert(keys.length <= held_said_chars_max, 'a parsed message is no larger than its text')

  if (said === null) return null
  if (keys.length === 1 && said.ping === true) return { ping: true }
  if (keys.length === 1 && id_valid(said.gone)) return { gone: said.gone }

  const path = said.path
  const asks = keys.length === 2 && id_valid(said.ask) && typeof path === 'string'
  return asks && held_path_valid(path) ? { ask: said.ask as number, path } : null
}

export function held_said_encode(said: HeldSaid): string {
  const text = JSON.stringify(said)
  assert(held_said_read(text) !== null, 'a page says only what the board reads')
  assert(text.length <= held_said_chars_max, 'a question fits its bound')
  return text
}

export function held_heard_read(text: string): HeldHeard | null {
  assert(typeof text === 'string', 'the board speaks in text')
  const at = text.indexOf('\n')
  const line = at < 0 ? text : text.slice(0, at)
  const body = at < 0 ? '' : text.slice(at + 1)
  assert(line.length + body.length <= text.length, 'the head and body are the message')

  if (line.length > held_said_chars_max || body.length > held_answer_bytes_max) return null

  const head = json_object(line)

  if (head === null) return null
  if (head.pong === true && at < 0 && Object.keys(head).length === 1)
    return { head: { pong: true }, body }

  const { answer, status, type } = head
  const typed = typeof type === 'string' && type.length <= held_type_chars_max
  const whole = Number.isInteger(status) && (status as number) >= 200 && (status as number) <= 599
  if (!id_valid(answer) || !typed || !whole || Object.keys(head).length !== 3) return null

  return { head: { answer, status: status as number, type: type as string }, body }
}

export function held_answer_encode(answer: number, status: number, type: string, body: string) {
  assert(id_valid(answer) && Number.isInteger(status) && status >= 200 && status <= 599, 'a head')
  assert(type.length <= held_type_chars_max && body.length <= held_answer_bytes_max, 'in bounds')
  const head = JSON.stringify({ answer, status, type })
  assert(!head.includes('\n') && head.length <= held_said_chars_max, 'the head is one short line')
  return `${head}\n${body}`
}

export const held_pong = '{"pong":true}'

function json_object(text: string): Record<string, unknown> | null {
  assert(text.length <= held_said_chars_max, 'only a short line is parsed')
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch {
    return null
  }

  const object = value !== null && typeof value === 'object' && !Array.isArray(value)
  assert(!object || typeof value === 'object', 'an object is an object')
  return object ? (value as Record<string, unknown>) : null
}
