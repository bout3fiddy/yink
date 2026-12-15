import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { VirtualTime } from '../simulation/virtual_time'
import { canvas_encoder, canvas_worker_script, picture_alpha } from './canvas_blob_worker'

const size = { width: 40, height: 20 }
const file = new Blob(['one'], { type: 'image/png' })

function fixture(snapshot?: () => Promise<ImageBitmap>) {
  const time = new VirtualTime()
  let stopped = 0
  const jobs: number[] = []
  const worker = {
    terminate() { stopped++ },
    postMessage({ id }: { id: number }) { jobs.push(id) },
  } as unknown as Worker
  const encoder = canvas_encoder(worker, time, snapshot)
  const paint = () => encoder.picture(file, size)
  const reply = (id: number, blob: Blob | null) => {
    worker.onmessage!(new MessageEvent('message', { data: [id, blob] }))
  }
  return { encoder, worker, time, paint, reply, jobs, stopped: () => stopped }
}

for (const why of ['timeout', 'error', 'messageerror']) {
  test('a worker ' + why + ' gives every job back and cannot keep taking files', async () => {
    const { worker, time, paint, reply, jobs, stopped } = fixture()
    const first = paint()
    const second = paint()
    if (why === 'timeout') time.run_next(time.now_ms() + 10_000)
    if (why === 'error') worker.onerror!(new ErrorEvent('error'))
    if (why === 'messageerror') worker.onmessageerror!(new MessageEvent('messageerror'))
    expect(stopped()).toBe(1)
    reply(2, file)
    expect(await Promise.all([first, second, paint()])).toEqual([null, null, null])
    expect(jobs).toHaveLength(2)
    expect(time.run_next(time.now_ms() + 10_000)).toBe(false)
  })
}

test('a late reply or codec failure affects only the matching picture', async () => {
  const { paint, reply, time } = fixture()
  const first = paint()
  const second = paint()
  reply(2, file)
  reply(2, null)
  reply(1, null)
  expect(await first).toBeNull()
  expect(await second).toBe(file)
  const next = paint()
  reply(3, file)
  expect(await next).toBe(file)
  expect(time.run_next(time.now_ms() + 10_000)).toBe(false)
})

test('a full encoder or a failed transfer hands back just the refused picture', async () => {
  const { worker, paint, time, reply, jobs } = fixture()
  const send = worker.postMessage
  worker.postMessage = () => { throw Error('cannot clone') }
  expect(await paint()).toBeNull()
  worker.postMessage = send
  const outstanding = Array.from({ length: 64 }, paint)
  expect(await paint()).toBeNull()
  expect(jobs).toHaveLength(64)
  for (const id of jobs) reply(id, file)
  expect((await Promise.all(outstanding)).every((result) => result === file)).toBe(true)
  expect(time.run_next(time.now_ms() + 10_000)).toBe(false)
})

test('the deadline and slot cover even a snapshot that arrives after shutdown', async () => {
  let ready!: (bitmap: ImageBitmap) => void
  let closed = 0
  let snapshots = 0
  const deferred = new Promise<ImageBitmap>((done) => { ready = done })
  const { time, jobs, encoder } = fixture(() => {
    snapshots++
    return deferred
  })
  const pending = Array.from({ length: 65 }, () => encoder.blob({} as HTMLCanvasElement))
  expect(snapshots).toBe(64)
  expect(time.run_next(time.now_ms() + 10_000)).toBe(true)
  expect((await Promise.all(pending)).every((one) => one === null)).toBe(true)
  ready({ ...size, close: () => { closed++ } })
  await Promise.resolve()
  expect(closed).toBe(64)
  expect(jobs).toHaveLength(0)
})

test('a failed snapshot gives the native canvas a turn and frees its timer', async () => {
  const { encoder, time } = fixture(async () => { throw Error('cannot snapshot') })
  expect(await encoder.blob({} as HTMLCanvasElement)).toBeNull()
  expect(time.run_next(time.now_ms() + 10_000)).toBe(false)
})

test('a mask uses the scaled bitmap directly and shares the bounded worker', async () => {
  const { encoder, jobs, reply, time } = fixture()
  let closed = 0
  const bitmap = { ...size, close: () => { closed++ } } as ImageBitmap
  const mask = encoder.alpha(bitmap)
  expect(closed).toBe(1)
  expect(jobs).toEqual([1])
  reply(1, file)
  expect(await mask).toBe(file)
  expect(time.run_next(time.now_ms() + 10_000)).toBe(false)
  // A browser that did not resize the original still needs the SDK fallback.
  expect(await picture_alpha(bitmap, 20, 10)).toBeNull()
  expect(closed).toBe(2)
})

for (const mode of ['stage', 'other', 'refused']) {
  test('the graphics worker initializes once without losing the first job, ' + mode, async () => {
    let reads = 0
    const replies: unknown[] = []
    const scope = {
      OffscreenCanvas: class {
        getContext(type: string) {
          if (type !== '2d') return { transferFromImageBitmap() {} }
          return {
            fillRect() {},
            getImageData() {
              reads++
              if (mode === 'refused') throw new Error('unavailable')
            },
          }
        }
        async convertToBlob() { return file }
      },
      postMessage: (value: unknown) => replies.push(value),
      onmessage: async (_message: object) => {},
    }
    runInNewContext(canvas_worker_script(mode !== 'other'), scope)
    expect(reads).toBe(mode === 'other' ? 0 : 1)
    expect(replies).toHaveLength(0)
    await scope.onmessage({ data: { id: 8, source: { ...size, close() {} } } })
    expect(replies).toEqual([[8, file]])
    expect(reads).toBe(mode === 'other' ? 0 : 1)
  })
}
