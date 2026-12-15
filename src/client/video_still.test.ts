import { expect, test } from 'bun:test'
import { pictures_count_max } from '../shared/board_picture'
import { VirtualTime } from '../simulation/virtual_time'
import { canvas_reads, PictureReads } from './picture_reads'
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

test('discarded frames free the waiting list before a stalled picture finishes', async () => {
  for (const reason of ['cancel', 'deadline']) {
    const clock = new VirtualTime()
    let release!: () => void
    const reads = new PictureReads<string>(async (src) => {
      if (src === 'slow') await new Promise<void>((done) => { release = done })
      return src
    }, 1)
    const slow = reads.read('slow')
    const films = Array.from({ length: pictures_count_max - 1 }, film)
    for (const view of films) {
      const stop = new AbortController()
      const frame = video_still(reads, view, src, stop.signal, 1500, clock)
      if (reason === 'cancel') stop.abort()
      else clock.run_next(clock.now_ms() + 1500)
      if (await frame) throw new Error('an expired video loaded')
    }
    const fresh = reads.read('fresh')
    release()
    expect(await slow).toBe('slow')
    expect(await fresh).toBe('fresh')
    expect(films.some((video) => video.src)).toBe(false)
  }
})

// A phone's worker still requests images and native video ranges over HTTP.
// Exercise the same queue the editor installs, with the first reads held while
// a canvas and an export both need a frame.
for (const safari of [false, true]) {
  const name = safari ? 'WebKit' : 'Chromium'
  test(name + ' bounds each ordering of paired pictures and video frames', async () => {
    for (const order of ['ppvv', 'vppv', 'vpvp', 'vvpp']) {
      const starts: string[] = []
      const clock = new VirtualTime()
      const load = (url: string, signal: AbortSignal) => {
        starts.push(url)
        return new Promise<null>((resolve) => {
          signal.addEventListener('abort', () => resolve(null), { once: true })
        })
      }
      const reads = canvas_reads('https:', safari, undefined, load, clock)
      const videos = [film(), film()]
      let next = 0
      const pending = Array.from(order, (kind, i) => kind === 'p'
        ? reads.read('image-' + i)
        : video_still(reads, videos[next++]!, src, undefined, 1500, clock))
      const active = starts.length + videos.filter((v) => v.src).length
      reads.stop()
      expect(active, order).toBe(2)
      expect(await Promise.all(pending)).toEqual([null, null, null, null])
      expect(clock.run_next(clock.now_ms() + 2000)).toBe(false)
    }
  })
}
