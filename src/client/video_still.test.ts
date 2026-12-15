import { expect, test } from 'bun:test'
import { VirtualTime } from '../simulation/virtual_time'
import { PictureReads } from './picture_reads'
import { video_still } from './video_still'

const src = '/api/video?session=one#t=1'

function film() {
  const video = Object.assign(new EventTarget(), {
    src: '',
    removeAttribute: () => { video.src = '' },
    load: () => {},
  })
  return video as unknown as HTMLVideoElement
}

test('pictures, paused videos and export frames share the canvas limit', async () => {
  const clock = new VirtualTime()
  const finish: (() => void)[] = []
  const reads = new PictureReads<string>((url) =>
    new Promise((done) => finish.push(() => done(url))), 2)
  const photos = [reads.read('one'), reads.read('two')]
  const view = film()
  const copy = film()
  const abort = new AbortController()
  const visible = video_still(reads, view, src, abort.signal, 20_000, clock)
  const export_frame = video_still(reads, copy, src, abort.signal, 1500, clock)
  expect(view.src).toBe('')
  expect(copy.src).toBe('')
  finish.shift()!()
  await photos[0]
  expect(view.src).toBe(src)
  expect(copy.src).toBe('')
  view.dispatchEvent(new Event('loadeddata'))
  expect(await visible).toBe(src)
  expect(copy.src).toBe(src)
  copy.dispatchEvent(new Event('error'))
  expect(await export_frame).toBeNull()
  finish.shift()!()
  expect(await Promise.all(photos)).toEqual(['one', 'two'])
  expect(clock.run_next(clock.now_ms() + 30_000)).toBe(false)
})

test('a queued frame respects its deadline and never starts after departure', async () => {
  for (const reason of ['deadline', 'element', 'board']) {
    const clock = new VirtualTime()
    const reads = new PictureReads<string>(async (url) => url, 1)
    const abort = new AbortController()
    const first = film()
    const second = film()
    const now = video_still(reads, first, src, abort.signal, 20_000, clock)
    const later = video_still(reads, second, src, abort.signal, 1500, clock)
    expect(first.src).toBe(src)
    if (reason === 'deadline') clock.run_next(clock.now_ms() + 1500)
    if (reason === 'element') abort.abort()
    if (reason === 'board') reads.stop()
    expect(await later).toBeNull()
    if (reason === 'deadline') first.dispatchEvent(new Event('loadeddata'))
    expect(await now).toBe(reason === 'deadline' ? src : null)
    expect(second.src).toBe('')
    expect(clock.run_next(clock.now_ms() + 30_000)).toBe(false)
  }
})
