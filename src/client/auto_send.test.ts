import { expect, test } from 'bun:test'
import { createShapeId } from 'tldraw'
import { microtasks_drain } from '../simulation/virtual_time'
import { heard_levels } from './auto_ear'
import { AutoSend, hand, hand_rest, linger, mic_linger, rest, voice_rest } from './auto_send'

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

test('a stroke drawn while an automatic message is in flight is sent next', async () => {
  const first = createShapeId('first')
  const second = createShapeId('second')
  const shapes = new Map<string, object>()
  type Change = {
    added: Record<string, object>
    updated: Record<string, [object, object]>
    removed: Record<string, object>
  }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => shapes.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: () => undefined,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const take = { phase: { get: () => 'idle' }, sends_itself: false }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const answer = Promise.withResolvers<void>()
  const sent: string[][] = []
  auto.chat = {
    free: true, agents: [], lane: null,
    aside: async (_text, selection) => {
      sent.push([...(selection?.ids ?? [])])
      if (sent.length === 1) await answer.promise
      return { kind: 'sent' }
    },
  }
  const draw = (id: string) => {
    const shape = { id, typeName: 'shape', type: 'draw', props: {} }
    shapes.set(id, shape)
    listen!({ changes: { added: { [id]: shape }, updated: {}, removed: {} } })
  }

  try {
    draw(first)
    now = 5000
    judge!()
    await microtasks_drain()
    expect(sent).toEqual([[first]])
    draw(second)
    answer.resolve()
    await microtasks_drain()

    now += hand.paper_least * 1000
    judge!()
    await microtasks_drain()
    expect(sent).toEqual([[first], [second]])
  } finally {
    auto.dispose()
  }
})
