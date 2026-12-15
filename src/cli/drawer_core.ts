// The agent hands its drawer one job at a time. A job that needs more than drawing
// is handed back. Only the agent holds the original board request.

import { assert } from '../shared/assert'
import { answer_text, step_text, user_line } from './agent_host_core'

export type DrawerJob = { id: string; text: string }

export type DrawerAction =
  | { kind: 'write'; line: string }
  | { kind: 'step'; id: string; text: string }
  | { kind: 'done'; id: string; text: string; failed: boolean }
  | { kind: 'handed_up'; id: string; why: string }
  | { kind: 'ask'; key: string; tool: string; input: Record<string, unknown> }

// More drawings than these waiting are handed up at once, not queued without end.
export const drawer_jobs_max = 8
export const drawer_full = 'The drawer has too many drawings waiting.'
export const drawer_gone = 'The drawer stopped.'

const hand_up = /^\s*HANDUP:?\s*/u

export class DrawerCore {
  private readonly waiting: DrawerJob[] = []
  private drawing:
    | { phase: 'idle' }
    | { phase: 'working' | 'waiting'; job: DrawerJob; said: string | null }
    = { phase: 'idle' }
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  constructor(private readonly uuid: () => string) {}

  draw(job: DrawerJob): DrawerAction[] {
    assert(job.id !== '' && job.text !== '', 'a drawing has an id and words')

    if (this.holding().includes(job.id)) return []

    if (this.waiting.length >= drawer_jobs_max) {
      return [{ kind: 'handed_up', id: job.id, why: drawer_full }]
    }

    this.waiting.push(job)
    return this.drawing.phase === 'idle' ? this.next() : []
  }

  // Each line the drawer's program prints, parsed.
  claude(message: Record<string, unknown>): DrawerAction[] {
    if (message.type === 'assistant') return this.stepped(message)

    if (message.type === 'result') return this.ended(message)

    if (message.type === 'control_request') return this.asked(message)

    return []
  }

  // The person answered a question the drawer asked before acting.
  answer(key: string, allow: boolean): DrawerAction[] {
    const ask = this.asks.get(key)

    if (ask === undefined) return []

    this.asks.delete(key)
    if (this.drawing.phase === 'waiting' && this.asks.size === 0) this.drawing.phase = 'working'
    const response = allow
      ? { behavior: 'allow', updatedInput: ask.input }
      : { behavior: 'deny', message: 'The person said no on the board.' }
    const line = JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: ask.request_id, response },
    })
    return [{ kind: 'write', line }]
  }

  // The drawer has gone: everything it held is handed up.
  gone(): DrawerAction[] {
    const held = this.holding()
    this.drawing = { phase: 'idle' }
    this.waiting.length = 0
    this.asks.clear()
    return held.map((id) => ({ kind: 'handed_up', id, why: drawer_gone }))
  }

  holding(): readonly string[] {
    const first = this.drawing.phase === 'idle' ? [] : [this.drawing.job.id]
    return [...first, ...this.waiting.map((job) => job.id)]
  }

  idle(): boolean {
    return this.drawing.phase === 'idle' && this.waiting.length === 0
  }

  private next(): DrawerAction[] {
    assert(this.drawing.phase === 'idle', 'one drawing at a time')
    const job = this.waiting.shift()

    if (job === undefined) return []

    this.drawing = { phase: 'working', job, said: null }
    return [{ kind: 'write', line: user_line(this.uuid(), job.text) }]
  }

  private stepped(message: Record<string, unknown>): DrawerAction[] {
    if (this.drawing.phase === 'idle') return []

    const { job } = this.drawing

    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? content : []
    const actions: DrawerAction[] = []

    for (const block of blocks) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_use') continue

      const step = step_text(String(block.name), (block.input ?? {}) as Record<string, unknown>)

      if (step === null || step === this.drawing.said) continue

      this.drawing.said = step
      actions.push({ kind: 'step', id: job.id, text: step })
    }

    return actions
  }

  private ended(message: Record<string, unknown>): DrawerAction[] {
    if (this.drawing.phase === 'idle') return []

    const { job } = this.drawing

    this.drawing = { phase: 'idle' }
    this.asks.clear()
    const words = typeof message.result === 'string' ? message.result : ''
    const failed = message.is_error === true || message.subtype !== 'success'

    const told: DrawerAction =
      !failed && hand_up.test(words)
        ? { kind: 'handed_up', id: job.id, why: words.replace(hand_up, '').trim() }
        : { kind: 'done', id: job.id, text: answer_text(words, failed), failed }
    return [told, ...this.next()]
  }

  private asked(message: Record<string, unknown>): DrawerAction[] {
    const request = message.request as Record<string, unknown> | undefined
    const request_id = message.request_id

    if (request?.subtype !== 'can_use_tool' || typeof request_id !== 'string') return []

    const key = this.uuid()
    const input = (request.input ?? {}) as Record<string, unknown>
    this.asks.set(key, { request_id, input })
    if (this.drawing.phase !== 'idle') this.drawing.phase = 'waiting'
    return [{ kind: 'ask', key, tool: String(request.tool_name), input }]
  }
}

// At most this many spare drawers run at once beside the kept one.
export const spares_max = 2

// Which drawer takes a delegated drawing: the kept one when it is free; a spare of its
// own, started for it and ended with it, while the kept one is busy and there is room; else
// the kept one's queue. With no kept drawer there is none to take it.
export function lane_pick(kept_idle: boolean | null, spares_count: number): 'kept' | 'spare' {
  assert(Number.isInteger(spares_count) && spares_count >= 0, 'spares are counted')
  assert(spares_count <= spares_max, 'spares are bounded')

  if (kept_idle === null || kept_idle) return 'kept'

  return spares_count < spares_max ? 'spare' : 'kept'
}
