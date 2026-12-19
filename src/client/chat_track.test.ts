// An answer in several messages read as a track: every step lies on the leg that led to the
// stop after it, and the steps after the last stop lead to the one the agent is on.

import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AnswerTrack, track_legs } from './chat_track'

const step = (at_ms: number) => ({ at_ms, text: `Step ${at_ms}` })
const said = [
  { at_ms: 10, text: 'Tests pass.' },
  { at_ms: 20, text: 'Merged.' },
]

test('each leg holds the steps since the stop before it; the answer is the last stop', () => {
  const steps = [step(1), step(5), step(10), step(12), step(25)]
  const { legs, ahead } = track_legs(said, steps, { text: 'Gate passed.', at_ms: 30 })
  expect(legs.map((leg) => leg.steps.map((s) => s.at_ms))).toEqual([[1, 5, 10], [12], [25]])
  expect(legs.map((leg) => leg.text)).toEqual(['Tests pass.', 'Merged.', 'Gate passed.'])
  expect(ahead).toEqual([])
})

test('while the agent works, the steps after the last stop lead to the one it is on', () => {
  const { legs, ahead } = track_legs(said, [step(3), step(15), step(21), step(22)], null)
  expect(legs.map((leg) => leg.steps.length)).toEqual([1, 1])
  expect(ahead.map((s) => s.at_ms)).toEqual([21, 22])
})

test('a stop with no work before it has an empty leg', () => {
  const { legs } = track_legs(said, [], { text: 'Done.', at_ms: 30 })
  expect(legs.every((leg) => leg.steps.length === 0)).toBe(true)
})

test('a fresh progress update clears the answer track quiet indicator', () => {
  const now = 10_000_000
  const original = Date.now
  Date.now = () => now
  try {
    const old_ms = now - 5 * 60_000
    const answer = {
      type: 'answer' as const,
      key: 'a:answer',
      lane: 'a',
      author: 'Birch',
      text: '',
      at_ms: old_ms,
      failed: false,
      canvas_revision: null,
      unread: false,
      writing: true as const,
      at_work: true,
      request: 'a',
      steps: [{ at_ms: old_ms, text: 'Running `bun test`' }],
    }
    const fresh = renderToStaticMarkup(
      createElement(AnswerTrack, {
        answer,
        said: [{ at_ms: now - 1_000, text: 'Tests passed.' }],
        time_of: () => 'now',
      }),
    )
    expect(fresh).not.toContain('quiet 5 min')
    expect(fresh).not.toContain('data-quiet="true"')

    const aged = renderToStaticMarkup(
      createElement(AnswerTrack, {
        answer: { ...answer, steps: [] },
        said: [{ at_ms: old_ms, text: 'Waiting on build.' }],
        time_of: () => 'then',
      }),
    )
    expect(aged).toContain('quiet 5 min')
    expect(aged).toContain('data-quiet="true"')
  } finally {
    Date.now = original
  }
})
