import { describe, expect, test } from 'bun:test'

import {
  gauges_line,
  gauges_of,
  gauges_told_now,
  gauges_valid,
  model_said,
  type GaugesRead,
} from './agent_gauges'

describe('agent gauges', () => {
  test('Claude says how full its memory is and how much of the plan is left', () => {
    const read: GaugesRead = {}
    const usage = {
      input_tokens: 2,
      cache_creation_input_tokens: 100_000,
      cache_read_input_tokens: 520_000,
      output_tokens: 3,
    }
    gauges_line(read, {
      type: 'assistant',
      message: { model: 'claude-opus-5-5', usage },
    })
    gauges_line(read, {
      type: 'rate_limit_event',
      rate_limit_info: {
        unifiedWindows: {
          five_hour: { utilization: 0.59, resetsAt: 1_797_400_000 },
          seven_day: { utilization: 0.2, resetsAt: 1_797_966_000 },
        },
      },
    })
    gauges_line(read, {
      type: 'result',
      modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 } },
    })
    expect(gauges_of(read)).toEqual({
      model: 'claude-opus-5-5',
      memory: 62,
      plan: { left: 41, whole_at_ms: 1_797_400_000_000 },
    })
  })

  test("a subagent's context is not the agent's", () => {
    const read: GaugesRead = {}
    const message = { model: 'claude-opus-5-5', usage: { input_tokens: 900 } }
    gauges_line(read, {
      type: 'assistant',
      message: { usage: { input_tokens: 100 } },
    })
    gauges_line(read, {
      type: 'assistant',
      parent_tool_use_id: 'tool_1',
      message,
    })
    expect(read.context_tokens).toBe(100)
  })

  test('the model is known as the program starts, before any turn ends', () => {
    const read: GaugesRead = {}
    const init = { type: 'system', subtype: 'init', model: 'gpt-6.2-astra' }
    expect(gauges_told_now(init)).toBe(true)
    gauges_line(read, init)
    expect(gauges_of(read)).toEqual({ model: 'gpt-6.2-astra' })
    expect(gauges_told_now({ type: 'assistant' })).toBe(false)
  })

})

describe('agent gauges, whole', () => {
  test('nothing read shows nothing, and nothing is made up', () => {
    expect(gauges_of({})).toEqual({})
    expect(gauges_of({ context_tokens: 5 })).toEqual({})
  })

  test('only whole gauges are read', () => {
    expect(gauges_valid({ memory: 62, plan: { left: 41, whole_at_ms: 1 } })).toBe(true)
    expect(gauges_valid({ memory: 101 })).toBe(false)
    expect(gauges_valid({ memory: 1.5 })).toBe(false)
    expect(gauges_valid({ plan: { left: 4 } })).toBe(false)
    expect(gauges_valid({ model: '--rm' })).toBe(false)
    expect(gauges_valid([])).toBe(false)
  })

  test('a model is said as a person says it', () => {
    expect(model_said('claude-opus-5-5')).toBe('Claude Opus 5.5')
    expect(model_said('gpt-6.2-astra')).toBe('GPT-6.2 Astra')
    expect(model_said('fable')).toBe('Fable')
  })
})

test('gauges with unknown fields are refused', () => {
  const plan = { left: 41, whole_at_ms: 1 }
  expect(gauges_valid({ memory: 62, plan, more: 1 })).toBe(false)
  expect(gauges_valid({ model: 'opus', more: 1 })).toBe(false)
  expect(gauges_valid({ more: 1 })).toBe(false)
  expect(gauges_valid({ model: 'opus', memory: 62, plan })).toBe(true)
})
