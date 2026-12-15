import { expect, test } from 'bun:test'
import { canvas_reads, PictureReads, picture_load } from './picture_reads'
import { picture_fetch } from './page_shots'
import { poll_fetch } from './poll_fetch'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { preview_turn } from './after_paint'

for (const kind of ['picture', 'page-shots']) {
  test(kind + ' shares reads, bounds bursts and cancels on departure', async () => {
    const active: string[] = []
    const finish: (() => void)[] = []
    const gone: string[] = []
    const queue = new PictureReads((src, signal) => {
      active.push(src)
      return new Promise<string | null>((done) => {
        const cancel = () => {
          gone.push(src)
          done(null)
        }
        signal.addEventListener('abort', cancel)
        finish.push(() => {
          signal.removeEventListener('abort', cancel)
          done(src)
        })
      })
    }, 2)
    const paths = Array.from({ length: 40 }, (_, i) => '/api/' + kind + '?id=' + i)
    const pending = paths.map((url) => queue.read(url))
    expect(queue.read(paths[0]!)).toBe(pending[0]!)
    expect(active).toEqual(paths.slice(0, 2))
    finish[0]!()
    expect(await pending[0]).toBe(paths[0]!)
    expect(active).toEqual(paths.slice(0, 3))
    queue.stop()
    expect((await Promise.all(pending)).filter(Boolean)).toEqual([paths[0]!])
    expect(gone).toEqual(paths.slice(1, 3))
    expect(await queue.read('late')).toBeNull()
    expect(active).toHaveLength(3)
  })
}

test('effect replay keeps pending work alive but the final cleanup cancels reads', async () => {
  const queue = new PictureReads(async (src) => src)
  const unmount = queue.mount()
  unmount()
  const stop = queue.mount()
  await Promise.resolve()
  expect(await queue.read('image')).toBe('image')
  stop()
  await Promise.resolve()
  expect(await queue.read('late')).toBeNull()
})

test('two stalled reads free their slots and failures do not start an unmetered load', async () => {
  const clock = new VirtualTime()
  const images: HTMLImageElement[] = []
  const make = () => {
    const image = { removeAttribute: () => {} } as unknown as HTMLImageElement
    images.push(image)
    return image
  }
  const queue = new PictureReads((src, signal) => picture_load(src, signal, make, clock), 2)
  const pending = ['held1', 'held2', 'failed', 'ok'].map((src) => queue.read(src))
  expect(images.length).toBe(2)
  const until = clock.now_ms() + 30_000
  expect(clock.run_next(until)).toBe(true)
  expect(clock.run_next(until)).toBe(true)
  await Promise.resolve()
  expect(images.length).toBe(4)
  images[2]!.onerror!(new Event('error'))
  images[3]!.onload!(new Event('load'))
  expect(await Promise.all(pending)).toEqual([null, null, null, 'ok'])
  expect(clock.run_next(until)).toBe(false)
})

test('zoom waits for decoded pixels and cancellation wins over a late decode', async () => {
  for (const cancel of [false, true]) {
    const clock = new VirtualTime()
    const gone = new AbortController()
    let ready!: () => void
    const decoded = new Promise<void>((done) => { ready = done })
    const stub = { removeAttribute: () => {}, decode: () => decoded }
    const image = stub as unknown as HTMLImageElement
    const pending = picture_load('large', gone.signal, () => image, clock)
    expect(image.decoding).toBe('async')
    image.onload!(new Event('load'))
    expect(await Promise.race([pending, Promise.resolve('waiting')])).toBe('waiting')
    if (cancel) gone.abort()
    ready()
    expect(await pending).toBe(cancel ? null : 'large')
    expect(clock.run_next(clock.now_ms() + 30_000)).toBe(false)
  }
})

test('remounting while a thumbnail loads shares bytes and owns distinct addresses', async () => {
  const queue = new PictureReads(picture_fetch)
  const src = 'data:image/png;base64,AA=='
  const first = queue.read(src)
  const second = queue.read(src)
  expect(first).toBe(second)
  const blob = await first
  expect(blob).toBeInstanceOf(Blob)
  const old = URL.createObjectURL(blob!)
  const current = URL.createObjectURL((await second)!)
  URL.revokeObjectURL(old)
  expect((await (await fetch(current)).blob()).size).toBe(1)
  URL.revokeObjectURL(current)
})

test('a browser read keeps its slot until the SDK can take the image', async () => {
  const turns: (() => void)[] = []
  const loads: string[] = []
  const queue = new PictureReads(
    async (src) => {
      loads.push(src)
      return src
    },
    1,
    (run) => turns.push(run),
  )
  const first = queue.read('a')
  const second = queue.read('b')
  await first
  expect(loads).toEqual(['a'])
  turns.shift()!()
  expect(await second).toEqual('b')
  expect(loads).toEqual(['a', 'b'])
  queue.stop()
  turns.shift()!()
})

// An HTTP image may finish from cache within a microtask. The export library
// still has to start its own read of the address. Simulate a whole page of hits.
for (const safari of [false, true]) {
  const name = safari ? 'WebKit' : 'Chromium'
  test(name + ' holds local image slots through handoff, even from cache', async () => {
    const turns: (() => void)[] = []
    const starts: string[] = []
    const paint = (run: () => void) => {
      turns.push(run)
      return () => {}
    }
    const queue = canvas_reads('http:', safari, paint, async (src) => {
      starts.push(src)
      return src
    })
    const urls = Array.from({ length: 40 }, (_, i) => 'picture-' + i)
    const images = urls.map((url) => queue.read(url))
    const slots = safari ? 2 : 3
    for (let at = 0; at < urls.length; at += slots) {
      await Promise.all(images.slice(at, at + slots))
      expect(starts).toEqual(urls.slice(0, at + slots))
      for (const next of turns.splice(0)) next()
    }
    expect(await Promise.all(images)).toEqual(urls)
    queue.stop()
  })
}

// A local stage can keep exporting after its tab loses visibility. Even an already
// requested paint may never run, or run much later when the tab is visible again.
for (const safari of [false, true]) {
  const name = safari ? 'WebKit' : 'Chromium'
  test(name + ' still loads pictures if painting stops between two cached reads', async () => {
    const clock = new VirtualTime()
    const frames: (() => void)[] = []
    const starts: string[] = []
    const paint = (run: () => void) => {
      frames.push(run)
      return () => {}
    }
    const load = async (src: string) => {
      starts.push(src)
      return src
    }
    const slots = safari ? 2 : 3
    const queue = canvas_reads('http:', safari, paint, load, clock)
    const urls = Array.from({ length: 3 * slots }, (_, i) => String(i))
    const results = urls.map((url) => queue.read(url))
    await Promise.all(results.slice(0, slots))
    expect(starts).toEqual(urls.slice(0, slots))
    const late = frames.splice(0)
    const until = clock.now_ms() + 500
    for (let i = 0; i < slots; i++) expect(clock.run_next(until)).toBe(true)
    // Handoffs can wake together. The second local file still waits
    // for the first transfer, even if it is already in cache.
    expect(starts).toEqual(urls.slice(0, slots + 1))
    await microtasks_drain()
    expect(starts).toEqual(urls.slice(0, 2 * slots))
    for (const frame of late) frame()
    expect(starts).toHaveLength(2 * slots)
    await Promise.all(results.slice(slots, 2 * slots))
    for (const frame of frames.splice(0)) frame()
    expect(await Promise.all(results)).toEqual(urls)
    for (const frame of frames) frame()
    expect(clock.run_next(clock.now_ms() + 500)).toBe(false)
    queue.stop()
  })
}

for (const hidden of [true, false]) {
  for (const cancelled of [true, false]) {
    const state = hidden ? 'hidden' : 'visible'
    const action = cancelled ? 'stops' : 'finishes'
    test('a ' + state + ' preview ' + action + ' even without a frame', () => {
      const clock = new VirtualTime()
      let frames = 0
      let stops = 0
      let runs = 0
      let late = () => {}
      const paint = (run: () => void) => {
        late = run
        frames++
        return () => { stops++ }
      }
      const cancel = preview_turn(() => runs++, paint, clock, hidden)
      expect(runs).toBe(0)
      expect(frames).toBe(hidden ? 0 : 1)
      if (cancelled) cancel()
      if (!hidden) expect(clock.run_next(clock.now_ms())).toBe(false)
      const until = clock.now_ms() + (hidden ? 0 : 500)
      expect(clock.run_next(until)).toBe(!cancelled)
      expect(runs).toBe(cancelled ? 0 : 1)
      late()
      cancel()
      expect(runs).toBe(cancelled ? 0 : 1)
      expect(stops).toBe(frames)
      expect(clock.run_next(until)).toBe(false)
    })
  }
}

// A real stage stalled with the first chat body and two pictures outstanding.
// Mix the queues in both orders. The phone's direct line has its own budget.
for (const safari of [false, true]) {
  const name = safari ? 'WebKit' : 'Chromium'
  test(name + ' shares local chat, photos, stills and the page list through the body', async () => {
    const old = Object.getOwnPropertyDescriptor(globalThis, 'location')
    Object.defineProperty(globalThis, 'location', {
      configurable: true, value: new URL('http://localhost/s/default'),
    })
    const starts: string[] = []
    const photos = Promise.withResolvers<string>()
    const release = Promise.withResolvers<void>()
    const load = (name: string) => {
      starts.push(name)
      return photos.promise
    }
    const chat = () => poll_fetch('/api/whiteboard/chat', {}, async () => {
      starts.push('chat')
      return new Response(new ReadableStream({
        async start(stream) {
          await release.promise
          stream.close()
        },
      }))
    })
    const canvas = canvas_reads('http:', safari, () => () => {}, load, new VirtualTime())
    const grid = new PictureReads(load)
    const phone = canvas_reads('https:', safari, undefined, load)
    try {
      const first = chat()
      const picture = canvas.read('picture')
      const video = canvas.read(() => load('video'))
      const thumbnail = grid.read('thumbnail')
      const paired = phone.read('paired')
      await microtasks_drain()
      expect(starts).toEqual(['chat', 'picture', 'paired'])
      release.resolve()
      await first
      await microtasks_drain()
      expect(starts).toEqual(['chat', 'picture', 'paired'])
      const next = chat()
      grid.stop()
      await microtasks_drain()
      expect(starts).toEqual(['chat', 'picture', 'paired', 'chat'])
      photos.resolve('ok')
      await Promise.all([picture, video, thumbnail, paired, next])
      expect(starts).toEqual(['chat', 'picture', 'paired', 'chat', 'video'])
    } finally {
      photos.resolve('ok')
      release.resolve()
      canvas.stop()
      grid.stop()
      phone.stop()
      if (old) Object.defineProperty(globalThis, 'location', old)
      else Reflect.deleteProperty(globalThis, 'location')
      await microtasks_drain()
    }
  })
}

test('a discarded video leaves the HTTP queue even while another canvas holds it', async () => {
  const held = Promise.withResolvers<string>()
  const photos = new PictureReads(() => held.promise, 1, undefined, 'http:')
  const videos = new PictureReads<string>(async (url) => url, 1, undefined, 'http:')
  const photo = photos.read('slow')
  const results: (string | null)[] = []
  const starts: string[] = []
  const frame = async () => {
    starts.push('expired')
    return 'expired'
  }
  try {
    const first = videos.read(frame).then((value) => results.push(value))
    const next = videos.read(async () => {
      starts.push('next')
      return 'next'
    })
    videos.discard(frame)
    await microtasks_drain()
    expect(results).toEqual([null])
    expect(starts).toEqual([])
    held.resolve('slow')
    await Promise.all([photo, first])
    expect(await next).toBe('next')
    expect(starts).toEqual(['next'])
  } finally {
    held.resolve('slow')
    photos.stop()
    videos.stop()
    await microtasks_drain()
  }
})

test('leaving the board cancels both active and waiting HTTP video frames', async () => {
  const videos = new PictureReads<string>(async (url) => url, 2, undefined, 'http:')
  const starts: string[] = []
  const playing = videos.read((signal) => {
    starts.push('playing')
    return new Promise<null>((done) => {
      signal.addEventListener('abort', () => done(null), { once: true })
    })
  })
  const queued = videos.read(async () => {
    starts.push('queued')
    return 'queued'
  })
  videos.stop()
  expect(await Promise.all([playing, queued])).toEqual([null, null])
  expect(starts).toEqual(['playing'])
})

test('stalled local images always leave one background slot for Follow', async () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: new URL('http://localhost/s/default'),
  })
  const held = Promise.withResolvers<string>()
  const started: string[] = []
  const load = (url: string) => {
    started.push(url)
    return held.promise
  }
  const canvas = canvas_reads('http:', true, () => () => {}, load, new VirtualTime())
  const grid = new PictureReads(load)
  try {
    const reads = [canvas.read('picture'), grid.read('saved')]
    const post = poll_fetch('/api/follow', { method: 'POST' }, async () => {
      started.push('follow')
      return Response.json({})
    })
    await microtasks_drain()
    expect(started).toEqual(['picture', 'follow'])
    held.resolve('image')
    await Promise.all([...reads, post])
    expect(started).toEqual(['picture', 'follow', 'saved'])
  } finally {
    held.resolve('image')
    canvas.stop()
    grid.stop()
    if (old) Object.defineProperty(globalThis, 'location', old)
    else Reflect.deleteProperty(globalThis, 'location')
    await microtasks_drain()
  }
})
