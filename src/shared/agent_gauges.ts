// How much an agent has left: how full its memory of the chat is, and how much of the person's
// plan with its program is left before it fills again. Its host reads both from what its program
// prints, the board keeps the latest, and the agent's sheet shows them.

import { assert } from './assert'
import { model_pattern } from './agent_models'

export type AgentGauges = {
  // The model at work, as its program names it, such as "claude-opus-5-5".
  readonly model?: string

  // How full its memory of the chat is, in whole percent.
  readonly memory?: number

  // How much of the plan is left, in whole percent, and when it is whole again.
  readonly plan?: { readonly left: number; readonly whole_at_ms: number }
}

const percent_valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100

export function gauges_valid(value: unknown): value is AgentGauges {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const { model, memory, plan } = value as Record<string, unknown>
  assert(typeof value === 'object', 'gauges are read from an object')

  if (!Object.keys(value).every((key) => ['model', 'memory', 'plan'].includes(key))) return false

  if (model !== undefined && (typeof model !== 'string' || !model_pattern.test(model))) {
    return false
  }

  if (memory !== undefined && !percent_valid(memory)) return false

  if (plan === undefined) return true

  if (typeof plan !== 'object' || plan === null) return false

  const { left, whole_at_ms } = plan as Record<string, unknown>
  return (
    percent_valid(left) &&
    Object.keys(plan).length === 2 &&
    typeof whole_at_ms === 'number' &&
    Number.isSafeInteger(whole_at_ms) &&
    whole_at_ms > 0
  )
}

// What a host has read so far of its program's lines. The context it last sent is counted when
// the turn ends, against the window its program says the model has.
export type GaugesRead = {
  model?: string
  context_tokens?: number
  window_tokens?: number
  plan?: { left: number; whole_at_ms: number }
}

type Line = Record<string, unknown>

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0

// One line of Claude's stream, or one the Codex bridge put in its shape, read into the gauges.
export function gauges_line(read: GaugesRead, line: Line): void {
  assert(typeof line === 'object' && line !== null, 'a line is read whole')
  // A subagent's calls carry its own context, not the agent's.
  if (line.type === 'assistant' && line.parent_tool_use_id == null) {
    return assistant_read(read, line.message)
  }

  if (line.type === 'result') return window_read(read, line.modelUsage)

  // The model it starts with, before any turn says more.
  if (line.type === 'system' && line.subtype === 'init') {
    if (typeof line.model === 'string' && model_pattern.test(line.model)) read.model = line.model
    return
  }

  if (line.type === 'context_used') {
    assert(read !== null, 'gauges are read into something')
    read.context_tokens = count(line.tokens)
    if (count(line.window) > 0) read.window_tokens = count(line.window)
    if (typeof line.model === 'string' && model_pattern.test(line.model)) read.model = line.model
    return
  }

  if (line.type === 'rate_limit_event') return plan_read(read, line.rate_limit_info)
}

// Each call's usage is the whole context it was sent, with what it wrote back.
function assistant_read(read: GaugesRead, message: unknown) {
  if (typeof message !== 'object' || message === null) return

  const { usage, model } = message as Line
  assert(typeof message === 'object', 'a call is read from an object')
  if (typeof model === 'string' && model_pattern.test(model)) read.model = model

  if (typeof usage !== 'object' || usage === null) return

  const used = usage as Line
  const tokens =
    count(used.input_tokens) +
    count(used.cache_creation_input_tokens) +
    count(used.cache_read_input_tokens) +
    count(used.output_tokens)
  assert(Number.isFinite(tokens), 'the tokens sent are counted')
  if (tokens > 0) read.context_tokens = tokens
}

function window_read(read: GaugesRead, usage: unknown) {
  if (typeof usage !== 'object' || usage === null) return

  const entries = Object.entries(usage as Line)
  assert(entries.length < 1024, 'a turn uses a few models')
  const mine = entries.find(([model]) => model === read.model) ?? entries[0]
  const window = mine === undefined ? 0 : count((mine[1] as Line | null)?.contextWindow)
  assert(Number.isFinite(window), "a model's window is a count")
  if (window > 0) read.window_tokens = window
}

// The plan's windows, of which the fullest says how much is left.
function plan_read(read: GaugesRead, info: unknown) {
  if (typeof info !== 'object' || info === null) return

  const windows = (info as Line).unifiedWindows
  if (typeof windows !== 'object' || windows === null) return

  let fullest: { used: number; at_ms: number } | null = null

  for (const window of Object.values(windows as Line).slice(0, 8)) {
    if (typeof window !== 'object' || window === null) continue

    const { utilization, resetsAt } = window as Line
    const used = Math.min(1, count(utilization))
    const at_ms = Math.round(count(resetsAt) * 1000)
    if (at_ms > 0 && (fullest === null || used > fullest.used)) fullest = { used, at_ms }
  }

  if (fullest === null) return

  assert(fullest.used >= 0 && fullest.used <= 1, 'a window is used in part')

  read.plan = {
    left: Math.round((1 - fullest.used) * 100),
    whole_at_ms: fullest.at_ms,
  }
  assert(percent_valid(read.plan.left), 'what is left is a percent')
}

// The gauges to show, from what was read.
export function gauges_of(read: GaugesRead): AgentGauges {
  const { context_tokens: used, window_tokens: window } = read
  const memory =
    used !== undefined && window !== undefined && window > 0
      ? Math.min(100, Math.round((used / window) * 100))
      : undefined
  assert(used === undefined || Number.isFinite(used), 'the tokens in mind are a count')
  const gauges = {
    ...(read.model !== undefined && { model: read.model }),
    ...(memory !== undefined && { memory }),
    ...(read.plan !== undefined && { plan: read.plan }),
  }
  assert(gauges_valid(gauges), 'the gauges read are whole')
  return gauges
}

// A model as a person says it: "claude-opus-5-5" is "Claude Opus 5.5", "gpt-6.2-astra" is
// "GPT-6.2 Astra".
export function model_said(model: string): string {
  assert(model_pattern.test(model), 'a model is named as its program names it')
  const words: string[] = []
  assert(model.length <= 64, 'a model is named briefly')

  for (const part of model.split('-')) {
    const last = words.length - 1
    const number = /^\d+(\.\d+)?$/u.test(part)

    if (number && last >= 0 && /\d$/u.test(words[last]!)) words[last] += `.${part}`
    else if (number && last >= 0 && words[last] === 'GPT') words[last] += `-${part}`
    else if (part === 'gpt') words.push('GPT')
    else words.push(part.charAt(0).toUpperCase() + part.slice(1))
  }

  assert(words.length > 0, 'a model has a name')
  return words.join(' ')
}

// Whether a line may change the gauges enough to tell the board now: a call's usage waits for
// the turn's end, as many come in a turn.
export const gauges_told_now = (line: Line): boolean =>
  line.type === 'result' ||
  line.type === 'context_used' ||
  line.type === 'rate_limit_event' ||
  (line.type === 'system' && line.subtype === 'init')
