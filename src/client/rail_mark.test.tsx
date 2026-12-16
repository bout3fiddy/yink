// A board's tally in the list of boards (rail_mark.tsx), as Nanda chose it on 2026-12-16: a
// stroke for each thing waiting in the order it came, every fifth tied across the four before
// it, past ten their number, amber while a question waits; and the words a reader hears.

import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  mark_words,
  RailMark,
  tally_none,
  tally_shown,
  tally_stroke,
  tally_strokes_max,
  tally_sum,
  tally_width,
  type Tally,
} from './rail_mark'

const of = (marks: Tally['marks'], more = false): Tally => ({ marks, more })
const answers = (n: number) => Array.from({ length: n }, () => 'answer' as const)

test('the strokes keep the order things came in', () => {
  const marks = ['answer', 'question', 'answer'] as const
  expect(tally_shown(of(marks))).toEqual({ kind: 'strokes', marks })
  const html = renderToStaticMarkup(<RailMark tally={of(marks)} working={false} />)
  const kinds = [...html.matchAll(/data-kind="(\w+)"/g)].map((match) => match[1])
  expect(kinds).toEqual(['answer', 'question', 'answer'])
  expect(html).toContain('aria-hidden="true"')
})

test('every fifth stroke is tied across the four before it', () => {
  const [first, , , fourth, fifth] = [0, 1, 2, 3, 4].map(tally_stroke)

  // Four short slanted strokes, rising to the right, side by side.
  for (const [x1, y1, x2, y2] of [first!, fourth!]) {
    expect(x2).toBeGreaterThan(x1)
    expect(y1 - y2).toBeGreaterThan(2 * (x2 - x1))
  }

  // The fifth runs across all four, from before the first to past the fourth.
  const [x1, y1, x2, y2] = fifth!
  expect(x1).toBeLessThan(first![0])
  expect(x2).toBeGreaterThan(fourth![2])
  expect(y1 - y2).toBeLessThan(x2 - x1)

  // The next five stand apart, clear of the tie.
  expect(tally_stroke(5)[0]).toBeGreaterThan(x2 + 2)
  expect(tally_width(5)).toBeGreaterThan(x2)
  expect(tally_width(6)).toBeGreaterThan(tally_stroke(5)[2])
})

test('past ten the tally says the number, amber while a question waits', () => {
  expect(tally_shown(of(answers(tally_strokes_max))).kind).toBe('strokes')
  expect(tally_shown(of(answers(11)))).toEqual({ kind: 'number', count: '11', asks: false })
  const asking = of([...answers(10), 'question'])
  expect(tally_shown(asking)).toEqual({ kind: 'number', count: '11', asks: true })

  // Where the board sent its most answers, there may be more: it says so.
  expect(tally_shown(of(answers(10), true))).toEqual({ kind: 'number', count: '10+', asks: false })
  const html = renderToStaticMarkup(<RailMark tally={asking} working={false} />)
  expect(html).toContain('data-asks="true"')
  expect(html).toContain('>11<')
  expect(html).not.toContain('<path')
})

test('while an agent works a sprout stroke follows the others, or the name alone', () => {
  const quiet = renderToStaticMarkup(<RailMark tally={tally_none} working />)
  expect([...quiet.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1])).toEqual(['working'])
  expect(quiet).toContain('rail__tally-nib')
  const busy = renderToStaticMarkup(<RailMark tally={of(answers(4))} working />)
  expect([...busy.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1]).at(-1)).toBe('working')

  // The fifth, at work, is the tie the answer will be.
  const [x1, y1, x2, y2] = tally_stroke(4)
  expect(busy).toContain(`M${x1} ${y1}L${x2} ${y2}`)
  expect(renderToStaticMarkup(<RailMark tally={tally_none} working={false} />)).toBe('')
})

test("a folded project's tally is its boards' together", () => {
  const sum = tally_sum([of(['answer', 'question']), tally_none, of(['answer'], true)])
  expect(sum).toEqual(of(['answer', 'question', 'answer'], true))
})

test('the words say what the tally shows', () => {
  const tally = of(['answer', 'question', 'answer', 'question', 'answer'])
  expect(mark_words({ tally, working: true })).toBe(
    ', agent working, 2 questions, 3 new answers',
  )
  expect(mark_words({ tally: of(['question', 'answer']), working: false })).toBe(
    ', 1 question, 1 new answer',
  )
  expect(mark_words({ tally: of(answers(10), true), working: false })).toBe(
    ', 10 or more new answers',
  )
  expect(mark_words({ tally: tally_none, working: false, listening: true, sleeping: true })).toBe(
    ', agent sleeping',
  )
  expect(mark_words({ tally: tally_none, working: false, listening: true })).toBe(
    ', agent listening',
  )
  expect(mark_words({ tally: tally_none, working: false })).toBe('')
})
