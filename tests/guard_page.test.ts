// Feed the same init script the browser runs with individual frame, resource and channel
// events. None of these tests needs a browser, a server, a clock tick or a real payload.
import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { frame, frame_encode } from '../src/shared/relay_frames'
import { parts_cut } from '../src/shared/line_parts'
import { guard_page } from './fixtures/guard_page'
import { held_questions, limits, requests } from './guards'

function document_open() {
  let now = 0
  let ready = false
  let scheduled: (() => void)[] = []
  const faults: string[] = []
  const details: string[] = []
  let pulse: (() => void) | null = null
  const turns: string[] = []
  const inputs = new Map<string, (event: object) => void>()
  const entries = new Map<string, (list: object) => void>()
  const location = new URL('https://localhost/s/default/draw')
  class Storage {
    setItem() {}
  }
  class Peer {
    createDataChannel(_label: string) {
      return new Channel()
    }
  }
  class Channel extends EventTarget {
    open() { this.dispatchEvent(new Event('open')) }
    close() { this.dispatchEvent(new Event('close')) }
    send(_part: Uint8Array) {}
    receive(size: number) {
      this.dispatchEvent(new MessageEvent('message', { data: { byteLength: size } }))
    }
  }
  class PointerEvent {
    pointerId = 1
    constructor(readonly type: string) {}
  }
  const window = { WebSocket: class extends EventTarget {
    constructor(readonly url: string) { super() }
    send(_text: string) {}
  } }
  const context = {
    window, top: window, location, URL, Storage, PointerEvent, RTCPeerConnection: Peer,
    history: { replaceState() {}, pushState() {} },
    TextDecoder, TextEncoder,
    document: {
      hidden: false,
      hasFocus: () => true,
      addEventListener() {},
      querySelector: (selector: string) => selector === '.tl-canvas' || (ready && selector.includes('Pen')),
    },
    performance: { timeOrigin: 1000, now: () => now },
    console: { debug(line: string) {
      details.push(line)
      if (line.startsWith('turn ')) turns.push(line)
      else faults.push(line.split(' ')[0]!)
    } },
    addEventListener: (name: string, fn: (event: object) => void) => inputs.set(name, fn),
    requestAnimationFrame: (fn: () => void) => scheduled.push(fn),
    setInterval(fn: () => void) {
      expect(pulse).toBeNull()
      pulse = fn
      return 1
    },
    clearInterval() { pulse = null },
    PerformanceObserver: class {
      static supportedEntryTypes = ['longtask']
      constructor(readonly emit: (list: object) => void) {}
      observe({ type }: { type: string }) { entries.set(type, this.emit) }
    },
  }
  const config = [requests, held_questions, JSON.stringify(limits), JSON.stringify(frame), "''"]
  runInNewContext(`(${guard_page})(${config.join(',')})`, context)
  return {
    socket: () => new window.WebSocket('ws://localhost/api/held'),
    details,
    pulse(ms: number) {
      now += ms
      pulse?.()
    },
    running: () => pulse !== null,
    faults, turns, peer: new Peer(), storage: new Storage() as unknown as globalThis.Storage,
    input: (type: string, timeStamp?: number) =>
      inputs.get(type)!(Object.assign(new PointerEvent(type), { timeStamp })),
    ready: () => { ready = true },
    tell: (type: string, entry: object) => entries.get(type)!({ getEntries: () => [entry] }),
    visit: (search = '') => {
      location.pathname = '/draw'
      location.search = search
      context.history.pushState()
    },
    step(ms: number) {
      now += ms
      const callbacks = scheduled
      scheduled = []
      for (const run of callbacks) run()
      expect(scheduled.length).toBeLessThanOrEqual(1)
    },
  }
}

test('only screen changes emit their browser time and never the device code', () => {
  const page = document_open()
  page.step(100)
  page.visit('?device=secret')
  page.visit('?device=other')
  page.step(10)
  page.visit('?at=settings&device=secret')
  expect(page.turns).toEqual(['turn 1100 /draw?at=', 'turn 1110 /draw?at=settings'])
})

test('count paired chunks through an early tap, end at real input and start again on page turn', () => {
  const page = document_open()
  page.peer.createDataChannel('board').open()
  const live = page.peer.createDataChannel('live')
  live.receive(limits.paired_bytes)
  page.input('pointerdown')
  expect(page.faults).toEqual([])
  live.receive(1)
  expect(page.faults).toEqual(['bytes'])

  const mounted = document_open()
  mounted.peer.createDataChannel('board').open()
  const channel = mounted.peer.createDataChannel('live')
  mounted.ready()
  mounted.input('pointerdown')
  channel.receive(limits.paired_bytes + 1)
  expect(mounted.faults).toEqual([])
  mounted.storage.setItem('tldraw-sync.page.default', 'page:next')
  channel.receive(limits.paired_bytes + 1)
  expect(mounted.faults).toEqual(['bytes'])
})

test('a passive follower counts distinct turns but keeps the initial sync and repeated saves', () => {
  const page = document_open()
  page.peer.createDataChannel('board').open()
  const live = page.peer.createDataChannel('live')
  const keep = (id: string) => page.storage.setItem('tldraw-sync.page.default', id)
  live.receive(limits.paired_bytes - 1)
  keep('page:first')
  live.receive(1)
  keep('page:second')
  live.receive(limits.paired_bytes)
  expect(page.faults).toEqual([])
  keep('page:second')
  live.receive(1)
  expect(page.faults).toEqual(['bytes'])
})

test('the first followed turn on an untouched mounted board owns its bytes and frames', () => {
  const page = document_open()
  page.peer.createDataChannel('board').open()
  const live = page.peer.createDataChannel('live')
  live.receive(limits.paired_bytes)
  page.ready()
  page.storage.setItem('tldraw-sync.page.default', 'page:next')
  live.receive(limits.paired_bytes)
  expect(page.faults).toEqual([])
  page.step(limits.freeze_ms + 1)
  live.receive(1)
  expect(page.faults).toEqual(['freeze', 'bytes'])
})

test('the byte budget counts API bodies and leaves the application bundle out', () => {
  const page = document_open()
  const load = (name: string, encodedBodySize: number) =>
    page.tell('resource', { name: 'https://localhost/' + name, encodedBodySize })
  load('assets/app.js', 20_000_000)
  load('api/picture', limits.local_bytes)
  expect(page.faults).toEqual([])
  load('api/picture', 1)
  expect(page.faults).toEqual(['bytes'])
})

test('one frame loop catches a stall late in a drag, and long tasks work independently', () => {
  const cold = document_open()
  cold.visit()
  cold.step(limits.freeze_ms + 1)
  expect(cold.faults).toEqual(['freeze'])
  const queued = document_open()
  queued.step(limits.freeze_ms + 2)
  queued.input('pointerdown', 1)
  queued.step(0)
  expect(queued.faults).toEqual(['freeze'])
  expect(queued.details[0]).toContain('input age ' + (limits.freeze_ms + 1) + ' ms')
  const followed = document_open()
  followed.storage.setItem('tldraw-sync.page.default', 'page:one')
  followed.storage.setItem('tldraw-sync.page.default', 'page:two')
  followed.step(limits.freeze_ms + 1)
  expect(followed.faults).toEqual(['freeze'])
  const early = document_open()
  early.input('pointerdown')
  early.step(limits.freeze_ms + 1)
  expect(early.faults).toEqual(['freeze'])
  const page = document_open()
  page.input('pointerdown')
  for (let i = 0; i < 4; i++) page.step(limits.freeze_ms)
  expect(page.faults).toEqual([])
  page.input('pointerup')
  page.step(limits.freeze_ms + 1)
  expect(page.faults).toEqual(['freeze'])
  const task = document_open()
  task.input('keydown')
  task.tell('longtask', { startTime: 50, duration: limits.freeze_ms + 1 })
  expect(task.faults).toEqual(['freeze'])
})

test('paired chat must close with its board, using the real request and abort frames', () => {
  for (const cancel of [true, false]) {
    const page = document_open()
    const old = page.peer.createDataChannel('board')
    old.open()
    old.send(new Uint8Array([1, frame.body]))
    const channel = page.peer.createDataChannel('board')
    channel.open()
    old.close()
    const path = '/api/whiteboard/chat?session=default'
    const request = frame_encode({ type: frame.request, id: 11, method: 'GET', path, headers: [] })
    for (const part of parts_cut(request)) channel.send(part)
    page.visit()
    if (cancel) channel.send(parts_cut(frame_encode({ type: frame.abort, id: 11 }))[0]!)
    page.step(limits.cleanup_ms + 1)
    expect(page.faults).toEqual(cancel ? [] : ['lifetime'])
  }
})

test('time held cancellations at send even when delivery to the runner is late', () => {
  for (const late of [0, 1]) {
    const page = document_open()
    const socket = page.socket()
    socket.send('{"ask":1,"path":"/api/whiteboard/chat?session=default"}')
    page.visit()
    page.step(limits.cleanup_ms + late)
    socket.send('{"gone":1}')
    page.step(500)
    expect(page.faults).toEqual(late ? ['lifetime'] : [])
  }
})

test('a failed or dropped direct line cannot hide a large HTTP fallback', () => {
  for (const connected of [false, true]) {
    const page = document_open()
    const channel = page.peer.createDataChannel('board')
    if (connected) channel.open()
    channel.close()
    const name = 'https://localhost/api/picture'
    page.tell('resource', { name, encodedBodySize: limits.local_bytes + 1 })
    expect(page.faults).toEqual(['bytes'])
  }
})

test('a late frame reports if the event loop could still run, and the probe rests', () => {
  for (const ticking of [true, false]) {
    const page = document_open()
    expect(page.running()).toBe(false)
    page.input('pointerdown')
    page.input('pointerup')
    if (ticking) for (let n = 0; n < 9; n++) page.pulse(100)
    page.step(ticking ? 41 : 941)
    expect(page.faults).toEqual(['freeze'])
    expect(page.details[0]).toContain(ticking ? 'timer gap 100 ms' : 'timer gap 941 ms')
    expect(page.details[0]).toContain('pointerup')
    expect(page.details[0]).toContain('input age 941 ms')
    page.step(3000)
    expect(page.running()).toBe(false)
  }
})

test('the interaction timer stops even when the browser suspends every frame', () => {
  const page = document_open()
  page.input('keydown')
  page.pulse(3000)
  expect(page.running()).toBe(false)
  page.step(0)
  expect(page.faults).toEqual(['freeze'])
})
