// Fast cloud tie-breaker for Home's board router (board_route_llm.ts). Runs only when local
// Jev-0.8B is unsure or the person is answering a clarifying question. Returns a single JSON
// routing decision and exits immediately so the real board's agent can take over.

import { spawn } from 'node:child_process'
import { assert } from '../shared/assert'
import type { Time } from '../shared/time'

export type RouteBoard = { id: string; name: string; path?: string; about?: string }
export type RouteThread = {
  board_id: string
  chat_id?: string
  agent_name?: string
  state?: string
  page?: string | null
  page_name?: string | null
  titles?: readonly string[]
}
export type RouteTurn = { role: 'user' | 'router'; text: string }
export type RoutePayload = {
  query: string
  boards?: readonly RouteBoard[]
  threads?: readonly RouteThread[]
  history?: readonly RouteTurn[]
}

const llm_timeout_ms = 12_000

function format_thread(t: RouteThread): string {
  assert(typeof t.board_id === 'string', 'thread has a board_id')
  const bits: string[] = []
  if (t.page_name) bits.push(`page "${t.page_name}"`)
  if (t.titles && t.titles.length > 0) bits.push(t.titles.slice(0, 3).join('; '))
  assert(Array.isArray(bits), 'thread bits collected')
  const head = `board=${t.board_id} chat=${t.chat_id ?? ''} agent=${t.agent_name ?? ''}`
  return `- ${head} (${t.state ?? 'idle'}): ${bits.join(' | ')}`
}

function route_prompt(payload: RoutePayload): string {
  assert(typeof payload.query === 'string', 'query is a string')
  const boards = payload.boards ?? []
  const threads = payload.threads ?? []
  assert(Array.isArray(boards) && Array.isArray(threads), 'boards and threads are lists')

  const board_lines = boards.map((b) => {
    const head = b.path ? `${b.name} (${b.path})` : b.name
    return `- ${b.id} | ${head}${b.about ? ` — ${b.about}` : ''}`
  })
  const thread_lines = threads
    .filter((t) => t.page_name || (t.titles && t.titles.length > 0))
    .slice(0, 12)
    .map(format_thread)
  const convo = (payload.history ?? []).map(
    (h) => `${h.role === 'user' ? 'User' : 'Router'}: ${h.text}`,
  )
  convo.push(`User: ${payload.query}`)

  return [
    'Route the user message from Yink Home to the right board or existing thread.',
    'Reply with ONLY a single JSON object, no markdown fences, no commentary:',
    '{"action":"route"|"ask"|"new_board","board_id":string|null,' +
      '"chat_id":string|null,"agent_name":string|null,"question":string|null,' +
      '"suggested_name":string|null,"alternatives":[{"board_id":string,"board_name":string}]}',
    'Rules:',
    '- Pick "route" whenever one board or thread fits, even with indirect phrasing.',
    '- Pick "ask" ONLY if truly ambiguous between 2-3 boards/threads; ask one short plain',
    '  question (max 18 words) and list up to 3 alternatives.',
    '- Pick "new_board" if no board fits; set suggested_name (2-4 words) and a short plain',
    '  question offering to create it.',
    'Boards:',
    ...board_lines,
    ...(thread_lines.length > 0 ? ['Active/recent threads:', ...thread_lines] : []),
    'Conversation:',
    ...convo,
  ].join('\n')
}

function run_cli(
  bin: string,
  args: string[],
  timeout_ms: number,
  time: Time,
): Promise<string | null> {
  assert(bin.length > 0, 'binary name is non-empty')
  assert(timeout_ms > 0, 'timeout is positive')
  return new Promise((resolve) => {
    let out = ''
    let done = false
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    const handle = time.timeout_set(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Already exited.
      }
      finish(null)
    }, timeout_ms)
    const finish = (val: string | null) => {
      if (done) return
      done = true
      time.timeout_clear(handle)
      resolve(val)
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
    })
    child.once('error', () => finish(null))
    child.once('close', (code) => finish(code === 0 ? out.trim() : null))
  })
}

function parse_json_object(raw: string): Record<string, unknown> | null {
  assert(typeof raw === 'string', 'raw output is a string')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  assert(start >= -1 && end >= -1, 'indices are valid')
  if (start === -1 || end <= start) return null
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1))
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function normalize_alts(
  raw_alts: unknown,
  by_id: Map<string, RouteBoard>,
): Array<{ board_id: string; board_name: string; prob: number }> {
  assert(by_id instanceof Map, 'board map provided')
  const list = Array.isArray(raw_alts) ? raw_alts : []
  assert(Array.isArray(list), 'alternatives list normalized')
  const out: Array<{ board_id: string; board_name: string; prob: number }> = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const bid = (item as { board_id?: unknown }).board_id
    if (typeof bid !== 'string' || !by_id.has(bid)) continue
    out.push({ board_id: bid, board_name: by_id.get(bid)!.name, prob: 0 })
    if (out.length >= 3) break
  }
  return out
}

function normalize_result(
  parsed: Record<string, unknown>,
  payload: RoutePayload,
): Record<string, unknown> | null {
  assert(parsed !== null && typeof parsed === 'object', 'parsed is an object')
  const boards = payload.boards ?? []
  const by_id = new Map(boards.map((b) => [b.id, b]))
  const threads = payload.threads ?? []
  assert(by_id.size <= boards.length, 'board map built')

  const action = parsed.action
  if (action !== 'route' && action !== 'ask' && action !== 'new_board') return null

  const bid =
    typeof parsed.board_id === 'string' && by_id.has(parsed.board_id) ? parsed.board_id : null
  if (action === 'route' && bid === null) return null

  const thread =
    typeof parsed.chat_id === 'string'
      ? threads.find((t) => t.board_id === bid && t.chat_id === parsed.chat_id)
      : undefined

  return {
    action,
    board_id: bid,
    board_name: bid ? by_id.get(bid)!.name : null,
    chat_id: thread?.chat_id ?? null,
    agent_name: thread?.agent_name ?? null,
    page: thread?.page ?? null,
    question: typeof parsed.question === 'string' ? parsed.question.trim() : null,
    suggested_name:
      typeof parsed.suggested_name === 'string' ? parsed.suggested_name.trim() : null,
    alternatives: normalize_alts(parsed.alternatives, by_id),
    via: 'fast-llm',
  }
}

export async function fast_llm_route(
  payload: RoutePayload,
  time: Time,
): Promise<Record<string, unknown> | null> {
  assert(typeof payload.query === 'string', 'query is present')
  assert(llm_timeout_ms > 0, 'llm timeout is positive')
  if (process.env.BOARD_ROUTE_LLM === '0') return null

  const prompt = route_prompt(payload)
  const haiku_args = [
    '--model',
    'haiku',
    '-p',
    '--no-session-persistence',
    '--tools',
    '',
    '--',
    prompt,
  ]
  const agy_args = ['--model', 'gemini-4-hydrogen-low', '--print', prompt]
  const raw =
    (await run_cli('claude', haiku_args, llm_timeout_ms, time)) ??
    (await run_cli('agy', agy_args, llm_timeout_ms, time))
  if (!raw) return null
  const parsed = parse_json_object(raw)
  return parsed ? normalize_result(parsed, payload) : null
}
