import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { camera_glide, glide_path, type Clock, type View } from './view_glide'

// The board's clock as a test keeps it: an opening's time, and a curve that settles as it
// arrives, as the board's does.
const clock: Clock = { open_ms: 280, ease: (t) => 1 - (1 - t) ** 3 }

const steps = (from: View, to: View) => {
  const path = glide_path(from, to, clock)
  return Array.from({ length: 101 }, (_, n) => path.at(n / 100))
}
const widest = (views: View[]) => Math.max(...views.map((view) => view.w))

test('a glide starts where the view is and ends exactly where it goes', () => {
  const from = { x: 100, y: 50, w: 1200 }
  const to = { x: 9000, y: 7000, w: 900 }
  const path = glide_path(from, to, clock)
  expect(path.at(0)).toEqual(from)
  expect(path.at(1)).toEqual(to)
  expect(path.at(-1)).toEqual(from)
  expect(path.at(2)).toEqual(to)
})

test('it pulls back to travel, further the further it goes, and only so far as it needs', () => {
  const from = { x: 0, y: 0, w: 1000 }
  const next = steps(from, { x: 1500, y: 0, w: 1000 })
  const far = steps(from, { x: 12000, y: 4000, w: 1000 })
  const close = steps(from, { x: 100, y: 0, w: 1000 })
  expect(widest(next)).toBeGreaterThan(1300)
  expect(widest(far)).toBeGreaterThan(2 * widest(next))
  expect(widest(close)).toBeLessThan(1050)

  // It travels on, never back, from one end to the other.
  for (let n = 1; n < far.length; n++) expect(far[n]!.x).toBeGreaterThanOrEqual(far[n - 1]!.x)

  // It sets off at once, as an answer to the press, and settles as it arrives.
  expect(far[100]!.x - far[99]!.x).toBeLessThan(far[51]!.x - far[50]!.x)
  expect(far[100]!.x - far[99]!.x).toBeLessThan(far[1]!.x - far[0]!.x)
})

test('zooming in place keeps the middle still and the width moving one way', () => {
  const zoom = steps({ x: 40, y: 60, w: 4000 }, { x: 40, y: 60, w: 500 })

  for (let n = 1; n < zoom.length; n++) {
    expect(zoom[n]).toMatchObject({ x: 40, y: 60 })
    expect(zoom[n]!.w).toBeLessThanOrEqual(zoom[n - 1]!.w)
  }

  expect(glide_path({ x: 1, y: 1, w: 10 }, { x: 1, y: 1, w: 10 }, clock).at(0.5)).toEqual({
    x: 1,
    y: 1,
    w: 10,
  })
})

test('a glide takes the time of an opening, longer the further it goes, within a while', () => {
  const from = { x: 0, y: 0, w: 1000 }
  const ms = (to: View) => glide_path(from, to, clock).ms
  const still = ms(from)
  const next = ms({ x: 1500, y: 0, w: 1000 })
  const far = ms({ x: 80_000, y: 60_000, w: 300 })
  expect(still).toBe(clock.open_ms)
  expect(next).toBeGreaterThan(still)
  expect(far).toBeGreaterThan(next)
  expect(far).toBeLessThan(1000)

  // Where the reader asks for stillness the board's times are nothing, and so is a glide's.
  const still_clock = { ...clock, open_ms: 0 }
  expect(glide_path(from, { x: 80_000, y: 60_000, w: 300 }, still_clock).ms).toBe(0)
})

test('a view with no width is no view', () => {
  expect(() => glide_path({ x: 0, y: 0, w: 0 }, { x: 1, y: 1, w: 1 }, clock)).toThrow()
  expect(() => glide_path({ x: 0, y: 0, w: 1 }, { x: Number.NaN, y: 1, w: 1 }, clock)).toThrow()
})

test('a late tick of a replaced glide cannot move the camera or end its successor', () => {
  const listeners = new Map<string, (ms: number) => void>()
  const steps: number[] = []
  const editor = {
    user: { getAnimationSpeed: () => 1 },
    getViewportScreenBounds: () => ({ w: 600, h: 400 }),
    getCamera: () => ({ x: 0, y: 0, z: 1 }),
    setCamera: ({ x }: View) => {
      steps.push(x)
      listeners.get('stop-camera-animation')?.(0)
    },
    on: (name: string, f: (ms: number) => void) => listeners.set(name, f),
    off: (name: string, f: (ms: number) => void) => {
      if (listeners.get(name) === f) listeners.delete(name)
    },
  } as unknown as Editor
  camera_glide(editor, { x: 1, y: 0, z: 1 }, clock)
  const stale = listeners.get('tick')!
  camera_glide(editor, { x: 2, y: 0, z: 1 }, clock)
  stale(1000)
  listeners.get('tick')!(16)
  listeners.get('tick')!(1000)
  expect(steps).toHaveLength(2)
  expect(steps[1]).toBe(2)
  expect(listeners.size).toBe(0)

  camera_glide(editor, { x: 3, y: 0, z: 1 }, clock)
  listeners.get('stop-camera-animation')!(0)
  expect(listeners.size).toBe(0)
})
