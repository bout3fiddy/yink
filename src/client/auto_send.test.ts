import { expect, test } from 'bun:test'
import { heard_levels } from './auto_ear'
import { hand, hand_rest, linger, mic_linger, rest, voice_rest } from './auto_send'

test('a request goes almost at once, and thinking aloud is given time', () => {
  expect(voice_rest({ words: 'Make the heading warmer.', asked: true })).toBe(rest.asked)
  expect(voice_rest({ words: 'It feels a bit cramped.', asked: false })).toBe(rest.thinking)
})

test('a sentence left hanging waits, even when something was asked', () => {
  for (const words of ['show me a screen grab of', 'find a photo and...', 'Put it in the,']) {
    expect(voice_rest({ words, asked: true })).toBe(rest.hanging)
  }
  expect(voice_rest({ words: 'Switch it off.', asked: true })).toBe(rest.asked)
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
  expect(rested).toMatchObject({ speaking: false, asked: false })
  expect(rested!.quiet).toBeGreaterThan(0.9)
})

test('the microphone waits longer only when the models expect more', () => {
  expect(mic_linger({ more: 0.85 })).toBe(linger.more)
  expect(mic_linger({ more: 0.02 })).toBe(linger.done)
  expect(mic_linger({ more: null })).toBe(linger.done)
})
