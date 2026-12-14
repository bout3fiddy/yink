// The board's bound on requests at work at once (http_work.ts): a page's held questions have room
// of their own, so however many wait, a page, an agent's call or a drawing is never refused for
// them, and none of them is refused for the rest.

import { expect, test } from 'bun:test'
import { HttpWork, held_waiting_max, requests_max } from './http_work'

const never = () => new Promise<Response>(() => undefined)
const ok = () => Promise.resolve(new Response('ok'))

test('held questions and other requests each have room of their own', async () => {
  const held = new HttpWork()
  for (let count = 0; count < held_waiting_max; count += 1) held.held_run(never)
  expect(((await held.held_run(ok)) as Response).status).toBe(503)
  expect(await ((await held.run(ok)) as Response).text()).toBe('ok')

  const busy = new HttpWork()
  for (let count = 0; count < requests_max; count += 1) busy.run(never)
  expect(((await busy.run(ok)) as Response).status).toBe(503)
  expect(await ((await busy.held_run(ok)) as Response).text()).toBe('ok')
})

test('a board that stops waits for its held questions as for its other requests', async () => {
  const work = new HttpWork()
  let end: (response: Response) => void = () => {}
  work.held_run(() => new Promise<Response>((done) => (end = done)))
  let drained = false
  const closing = work.close().then(() => (drained = true))
  await Bun.sleep(5)
  expect(drained).toBe(false)
  end(new Response('late'))
  await closing
  expect(drained).toBe(true)
  expect(((await work.held_run(ok)) as Response).status).toBe(503)
})
