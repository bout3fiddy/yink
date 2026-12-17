import { expect, test } from 'bun:test'
import { heard_levels } from './auto_ear'
import { hand, hand_rest, linger, mic_linger, rest, voice_rest } from './auto_send'

test('a finished turn goes after a short rest, and an unfinished one is given time', () => {
  expect(voice_rest({ done: 0.97 })).toBe(rest.finished)
  expect(voice_rest({ done: 0.04 })).toBe(rest.going)
  expect(voice_rest({ done: null })).toBe(rest.going)
})

test('the hand is given twice its own rest, within bounds', () => {
  expect(hand_rest([], true)).toBe(hand.least)
  expect(hand_rest([0.3, 0.2], false)).toBe(hand.paper_least)
  expect(hand_rest([0.3, 1.6], false)).toBe(3.2)
  expect(hand_rest([9], true)).toBe(hand.most)
})

test('with the models away, the loudness alone says when a voice rests', () => {
  const [quiet, loud] = [Array<number>(30).fill(0.01), Array<number>(20).fill(0.6)]
  expect(heard_levels(quiet)).toBeNull()
  expect(heard_levels([...quiet, ...loud])).toMatchObject({ speaking: true })
  const rested = heard_levels([...loud, ...quiet])
  expect(rested).toMatchObject({ speaking: false, done: null })
  expect(rested!.quiet).toBeGreaterThan(0.9)
})

test('the microphone closes with a finished turn, and waits after an unfinished one', () => {
  expect(mic_linger({ done: 0.9 })).toBe(linger.done)
  expect(mic_linger({ done: null })).toBe(linger.done)
  expect(mic_linger({ done: 0.1 })).toBe(linger.more)
})
