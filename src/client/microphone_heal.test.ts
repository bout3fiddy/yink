import { afterEach, beforeEach, expect, test } from 'bun:test'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import {
  heal_turns_max,
  heal_way,
  heal_ways,
  microphone_healing,
  parted_ms,
} from './microphone_heal'

const fresh = { tries: 0, turns: 0 }
const deaf = { ever: false, muted: false }

test('a microphone never heard makes way in under a second, then is given longer each time', () => {
  expect(heal_way(fresh, { ...deaf, unheard_ms: 750 })).toBeNull()
  expect(heal_way(fresh, { ...deaf, unheard_ms: 800 })).toBe(heal_ways[0]!)
  const waits = heal_ways.map((way) => way.unheard_ms)
  expect(waits).toEqual([...waits].sort((a, b) => a - b))
  expect(heal_way({ tries: heal_ways.length, turns: 3 }, { ...deaf, unheard_ms: 9000 })).toBeNull()
})

// A headset may give nought between words: its pauses are no fault.
test('one that was heard is left through a pause, unless the device has muted it', () => {
  const heard = { ever: true, muted: false, unheard_ms: 2000 }
  expect(heal_way(fresh, heard)).toBeNull()
  expect(heal_way(fresh, { ...heard, muted: true })).toBe(heal_ways[0]!)
  expect(heal_way(fresh, { ...heard, unheard_ms: parted_ms })).toBe(heal_ways[0]!)
  expect(heal_way({ tries: 0, turns: heal_turns_max }, { ...heard, unheard_ms: 9000 })).toBeNull()
})

const before = new Map<string, PropertyDescriptor | undefined>()
let time: VirtualTime
let looks: (() => void)[]
beforeEach(() => {
  time = new VirtualTime()
  looks = []
  const globals = {
    document: { hidden: false },
    navigator: {},
    window: {
      setTimeout: time.timeout_set.bind(time),
      setInterval: (look: () => void) => looks.push(look),
      clearInterval: () => void (looks = []),
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    before.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true })
  }
})
afterEach(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was)
    else Reflect.deleteProperty(globalThis, name)
  }
})

// Microphones that the page is given one after another, each heard or not.
function device(heard: (boolean | 'refused')[]) {
  const said: string[] = []
  let given = 0
  let live = true
  let paused = false
  let taken = () => {}
  const held = (n: number) => {
    const track = { muted: false, stop: () => said.push(`closed ${n}`) }
    const stream = { getTracks: () => [track], getAudioTracks: () => [track], n }
    return { stream: stream as unknown as MediaStream, session_back: () => said.push(`back ${n}`) }
  }
  const healing = {
    able: () => true,
    away: (heard: boolean) => said.push(`away ${heard}`),
    back: (stream: MediaStream) => said.push(`on ${(stream as unknown as { n: number }).n}`),
    live: () => live,
    paused: () => paused,
    ended: () => said.push('ended'),
    healed: (_way: unknown, tries: number) => said.push(`healed ${tries}`),
    open: async (plain: boolean) => {
      given += 1
      said.push(plain ? 'asked plain' : 'asked')
      if (heard[given] === 'refused') throw new Error('refused')
      return held(given)
    },
    listen: ((stream: MediaStream, _live: unknown, ended: () => void) => {
      taken = ended
      const { n } = stream as unknown as { n: number }
      const hears = heard[n] === true
      return {
        stop: () => said.push(`stopped ${n}`),
        dead: () => !hears,
        hearing: () => ({ unheard_ms: hears ? 0 : 5000, ever: hears }),
      }
    }) as never,
  }
  const timers = {
    now_ms: () => time.now_ms(),
    after: (ms: number, run: () => void) => {
      const handle = time.timeout_set(run, ms)
      return () => time.timeout_clear(handle)
    },
    every: (_ms: number, run: () => void) => {
      looks.push(run)
      return () => { looks = [] }
    },
  }
  const input = microphone_healing(held(0), healing, timers)
  const turn = async () => {
    looks[0]?.()
    await microtasks_drain()
    time.run_next(time.now_ms() + 1000)
    await microtasks_drain()
  }
  const pause = () => (paused = !(live = false))
  const resume = () => (live = !(paused = false))
  return { input, said, turn, pause, resume, taken: () => taken() }
}

test('a deaf microphone is closed before another is opened, until one is heard', async () => {
  const { input, said, turn } = device([false, false, true])
  await turn()
  expect(said).toEqual(['away false', 'stopped 0', 'back 0', 'asked', 'on 1'])
  said.length = 0
  await turn()
  expect(said).toEqual(['away false', 'stopped 1', 'back 1', 'asked', 'on 2'])
  said.length = 0
  await turn()
  expect(said).toEqual(['healed 2'])
  expect(input.waking()).toBe(false)
  expect(input.heard()).toBe(true)
  input.stop()
  expect(said).toEqual(['healed 2', 'stopped 2', 'back 2'])
})

test('with every way tried the person is told, and no more are opened', async () => {
  const { input, said, turn } = device([false, false, 'refused', 'refused', true])
  await turn()
  await turn()
  time.run_next(time.now_ms() + 1000)
  await microtasks_drain()
  expect(said.filter((line) => line.startsWith('asked'))).toEqual(['asked', 'asked', 'asked plain'])
  expect(input.dead()).toBe(true)
  expect(input.waking()).toBe(false)
  said.length = 0
  await turn()
  expect(said).toEqual([])
})

test('a recording ended while another microphone opens opens none', async () => {
  const { input, said } = device([false, true])
  looks[0]!()
  time.run_next(time.now_ms() + 1000)
  input.stop()
  await microtasks_drain()
  expect(said).toEqual(['away false', 'stopped 0', 'back 0'])
})

// The light that says a microphone is open comes on for the person's press alone.
test('a microphone taken while recording is replaced, and while paused is not', async () => {
  const recording = device([true, true])
  recording.taken()
  time.run_next(time.now_ms() + 1000)
  await microtasks_drain()
  expect(recording.said).toContain('on 1')

  const paused = device([true, true])
  paused.pause()
  paused.taken()
  time.run_next(time.now_ms() + 1000)
  await microtasks_drain()
  expect(paused.said).toEqual(['ended'])
})

test('a microphone paused while another is awaited opens once the person goes on', async () => {
  for (const away of ['paused', 'hidden']) {
    const { input, said, pause, resume } = device([false, true])
    looks[0]!()
    if (away === 'paused') pause()
    else Object.assign(document, { hidden: true })
    time.run_next(time.now_ms() + 1000)
    await microtasks_drain()
    expect(said).toEqual(['away false', 'stopped 0', 'back 0'])

    if (away === 'paused') resume()
    else Object.assign(document, { hidden: false })
    time.run_next(time.now_ms() + 1000)
    await microtasks_drain()
    expect(said.slice(3)).toEqual(['asked', 'on 1'])
    input.stop()
  }
})
