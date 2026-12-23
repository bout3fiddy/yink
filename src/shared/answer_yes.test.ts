import { expect, test } from 'bun:test'
import {
  answer_yes, yes_asks_max, yes_picks_all, yes_picks_none, yes_picks_valid, yes_replied,
  yes_reply, yes_text_max,
} from './answer_yes'

const answer = [
  'Charts are drawn.', '', 'Asks:', '1. Push to main?', '2. Wide tables? [Swipe | Smaller text]',
].join('\n')
const asks = answer_yes(answer)!.asks

test('an answer’s last lines are read as its questions', () => {
  expect(answer_yes(answer)).toEqual({
    lead: 'Charts are drawn.',
    asks: [{ text: 'Push to main?' }, { text: 'Wide tables?', choices: ['Swipe', 'Smaller text'] }],
  })
  expect(answer_yes('Asks:\n1. Go on?\n')).toEqual({ lead: '', asks: [{ text: 'Go on?' }] })
})

test('what only resembles questions stays words', () => {
  for (const text of [
    'Asks:', 'Asks:\n2. Late?', 'Asks:\n1. One?\n\nMore.', 'Two things.\nAsks:\n1. One?',
    'Asks:\n1. Same?\n2. Same?', 'Asks:\n1. Pick? [One]', 'Asks:\n1. Pick? [A | A]',
    `Asks:\n1. ${'a'.repeat(yes_text_max + 1)}`, 'Asks:\n1. Hidden \u202e?', 'No questions.',
  ]) expect(answer_yes(text)).toBeNull()

  const many = (count: number) =>
    `Asks:\n${Array.from({ length: count }, (_, n) => `${n + 1}. Q${n}?`).join('\n')}`
  expect(answer_yes(many(yes_asks_max))?.asks.length).toBe(yes_asks_max)
  expect(answer_yes(many(yes_asks_max + 1))).toBeNull()
})

test('every set of picks is read back as it was sent, with the words typed after it', () => {
  for (const first of [null, 0]) {
    for (const second of [null, 0, 1]) {
      const picks = [first, second]
      const lines = yes_reply(asks, picks)

      if (first === null && second === null) {
        expect(lines).toBe('')
        continue
      }

      expect(yes_replied(asks, lines)).toEqual({ picks, rest: '' })
      const typed = `${lines}\n\nNot main yet.\nShow me.`
      expect(yes_replied(asks, typed)).toEqual({ picks, rest: 'Not main yet.\nShow me.' })
    }
  }
})

test('a question left alone is never a yes, nor is a yes in other words', () => {
  expect(yes_reply(asks, [null, 1])).toBe('2. Wide tables? Smaller text')
  expect(yes_replied(asks, 'yes, go ahead')).toBeNull()
  expect(yes_replied(asks, '1. Push to main? No')).toBeNull()
  expect(yes_reply([{ text: 'Go on?' }], [0])).toBe('Go on? Yes')
})

test('yes to all takes the choice the agent put first', () => {
  expect(yes_reply(asks, yes_picks_all(asks))).toBe('1. Push to main? Yes\n2. Wide tables? Swipe')
  expect(yes_reply(asks, yes_picks_none(asks))).toBe('')
  for (const bad of [[0], [0, 2], [1, 0], [0, -1], [0, 0.5], null, 'x'])
    expect(yes_picks_valid(asks, bad)).toBe(false)
})
