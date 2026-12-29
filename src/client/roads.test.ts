import { expect, test } from 'bun:test'
import { line_fixture } from './direct_line_fixture'

test('a direct line stays open when the wall clock steps forward', () => {
  const date_now = Date.now
  let wall = 0
  Date.now = () => wall
  try {
    const fixture = line_fixture(() => Date.now())
    wall += 120_000
    fixture.line.probe(30)
    expect(fixture.line.ended).toBe(false)
    wall += 60_000
    fixture.line.ping()
    expect(fixture.line.ended).toBe(false)
    fixture.line.end()
  } finally {
    Date.now = date_now
  }
})

test('a send given up while its line is met for fails at once', async () => {
  const { tick } = await import('./direct_line_fixture')
  const { DirectRoad } = await import('./direct_road')
  const { page_held } = await import('./page_hold')
  const { road_send } = await import('./roads')
  const held_before = page_held()
  const waits: number[] = []
  const road = new DirectRoad({
    origin: 'https://handshake.example',
    fetch: async () => new Response('handshake', { status: 200 }),
    meet: async () => new Promise<import('./direct_meet').Met>(() => undefined),
    wait: (ms) => {
      waits.push(ms)
      return new Promise<void>(() => undefined)
    },
    now_ms: () => 100_000,
  })
  const video = new Blob(['video'], { type: 'video/mp4' })
  const sent = road_send('/api/video', {}, video, () => undefined, road)
  await tick()
  expect(page_held()).toBe(true)
  const done = sent.done.then(() => null, (error: unknown) => error)
  sent.abort()
  const outcome = await Promise.race([done, tick().then(() => 'pending')])
  expect(outcome instanceof Error ? outcome.name : String(outcome)).toBe('AbortError')
  expect(page_held()).toBe(held_before)
  expect(waits).toEqual([])
})
