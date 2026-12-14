import { expect, test } from 'bun:test'
import { export_lane } from './export_lane'

test('queued previews stop on departure and a different board is independent', async () => {
  const calls: string[] = []
  const board = {}
  const gone = new AbortController()
  let release = () => {}
  const held = export_lane(() => new Promise<void>((done) => (release = done)), board)
  const pending = export_lane(async () => calls.push('old'), board, gone.signal).catch(() => 0)
  const other = export_lane(async () => calls.push('new'), {})
  gone.abort()
  const immediate = calls.slice()
  release()
  await Promise.all([held, pending, other])
  expect(immediate).toEqual(['new'])
  expect(calls).toEqual(['new'])
})

test('one preview runs at a time even after a failure, and waiting work has a bound', async () => {
  const board = {}
  let release = () => {}
  const held = export_lane(() => new Promise<void>((done) => (release = done)), board)
  const work = Array.from({ length: 10 }, () => export_lane(async () => true, board))
  const results = Promise.allSettled(work)
  release()
  await held
  expect((await results).some((one) => one.status === 'rejected')).toBe(true)
  await expect(
    export_lane(async () => {
      throw new Error('left')
    }, board),
  ).rejects.toThrow()
  expect(await export_lane(async () => true, board)).toBe(true)
})
