import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { VirtualTime, microtasks_drain } from '../src/simulation/virtual_time'
import { chat_reader } from '../src/client/chat_state'
import {
  exception_check, held_questions, limits, network_events, request_scope, requests, type Check,
} from './guards'

const url = (path: string) => new URL(path, 'http://localhost')
const polls = ['/api/follow?since=0', '/api/whiteboard/chat?session=default&wait=1',
  '/api/whiteboard/take/now?session=default&wait=1']

function window_open(direct = false) {
  const faults = new Set<Check>()
  const counter = requests(limits, (check) => faults.add(check), direct)
  counter.visit(url('/s/default'), 0)
  return { ...counter, faults }
}

test('a busy runner cannot fabricate a stall or hide three genuinely concurrent held reads', () => {
  for (const slow of [false, true]) {
    const faults = new Set<Check>()
    const screen = network_events(limits, (check) => faults.add(check))
    screen.visit(url('/s/default'), 1)
    polls.forEach((path, i) => screen.start(i, url(path), 'GET', 100 + i))
    screen.visit(url('/draw'), 150)
    polls.forEach((_, i) => screen.finish(i, 2500, {
      startTime: 50 + i, responseEnd: slow ? 1100 : 19,
    }))
    screen.sample(3000)
    expect([...faults].sort()).toEqual(slow ? ['lifetime', 'requests'] : [])
  }
})

test('late navigation delivery charges the departing board and spares the arriving one', () => {
  for (const leak of [true, false]) {
    const faults = new Set<Check>()
    const screen = network_events(limits, (check) => faults.add(check))
    screen.visit(url('/s/default/draw'), 1)
    if (leak) screen.start(1, url('/api/status?session=default'), 'GET', 5)
    screen.start(2, url('/api/status?session=next'), 'GET', 600)
    screen.finish(2, 601, { startTime: 110, responseEnd: 310 })
    if (leak) screen.finish(1, 602, { startTime: 5, responseEnd: 415 })
    // The runner got this after both ends. The page changed boards at 100.
    screen.visit(url('/s/next/draw'), 100)
    screen.sample(603)
    expect([...faults]).toEqual(leak ? ['lifetime'] : [])
  }
})

test('a route held before dispatch counts once and cannot finish after its own callback', () => {
  for (const late of [false, true]) {
    const faults = new Set<Check>()
    const screen = network_events(limits, (check) => faults.add(check))
    screen.visit(url('/draw'), 1)
    screen.start(1, url(polls[1]!), 'GET', 10)
    screen.visit(url('/s/default/draw'), late ? 500 : 1200)
    screen.finish(1, 1030, { startTime: 1010, responseEnd: 1018 })
    screen.sample(2000)
    expect([...faults]).toEqual(late ? ['lifetime'] : [])
  }
})

test('only an abandoned read with no network reply ends at document replacement', () => {
  for (const end of ['dropped', 'late', 'body', 'turn']) {
    const faults = new Set<Check>()
    const screen = network_events(limits, (check) => faults.add(check))
    screen.visit(url('/s/default'), 1)
    screen.start(1, url('/api/status?session=default'), 'GET', 5)
    if (end !== 'turn') screen.document_end(15)
    screen.visit(url('/draw'), 15)
    if (end === 'late') screen.finish(1, 500)
    if (end === 'body') screen.response(1)
    screen.sample(600)
    expect([...faults]).toEqual(end === 'dropped' ? [] : ['lifetime'])
  }
})

test('a stalled request without a final timing is still charged at teardown', () => {
  const faults = new Set<Check>()
  const screen = network_events(limits, (check) => faults.add(check))
  screen.visit(url('/s/default'), 1)
  polls.forEach((path, i) => screen.start(i, url(path), 'GET', 100 + i))
  screen.visit(url('/draw'), 150)
  screen.sample(3000)
  expect([...faults].sort()).toEqual(['lifetime', 'requests'])
})

test('two windows can hold four connections, a third poll in either starves the pair', () => {
  const windows = [window_open(), window_open()]
  for (const screen of windows) {
    polls.forEach((path, i) => screen.start(i, url(path), 'GET', 0))
    screen.sample(limits.held_ms - 1)
    expect(screen.faults.size).toBe(0)
  }
  windows[0]!.finish(2, limits.held_ms - 1)
  for (const screen of windows) screen.finish(0, 8000)
  expect(windows[0]!.faults.size).toBe(0)
  expect([...windows[1]!.faults]).toEqual(['requests'])
})

test('a budget failure names each transport, method and age without exposing queries', () => {
  const messages: string[] = []
  const meter = requests(limits, (_, detail) => messages.push(detail))
  meter.start(1, url('/api/follow?device=private'), 'POST', 10)
  meter.start(2, url('/api/features'), 'GET', 15)
  meter.start(3, url('/api/follow?since=23'), 'GET', 20, false)
  meter.start(4, url('/api/whiteboard/chat?session=private'), 'GET', 25)
  meter.sample(1000)
  expect(messages).toEqual([
    '4 open, 3 held: HTTP POST /api/follow 990ms, HTTP GET /api/features 985ms, ' +
      'socket GET /api/follow 980ms, HTTP GET /api/whiteboard/chat 975ms',
  ])
})

test('held reads share a socket but keep individual lifetimes across reconnects', () => {
  for (const leak of [true, false]) {
    const screen = window_open()
    const held = held_questions(screen)
    const old = held_questions(screen)
    old.sent(JSON.stringify({ ask: 2, path: polls[2] }), 0)
    polls.forEach((path, i) => held.sent(JSON.stringify({ ask: i + 1, path }), 0))
    screen.sample(1000)
    screen.visit(url('/draw'), 1000)
    old.close(1001)
    held.heard('{"answer":3,"status":200}\nnot parsed', 1002)
    held.sent('{"ping":true}', 1003)
    held.heard('{"pong":true}', 1004)
    if (!leak) held.sent('{"gone":2}', 1005)
    held.close(8000)
    expect([...screen.faults]).toEqual(leak ? ['lifetime'] : [])
  }
})

test('the burst limit applies to both transports, down to one request', () => {
  for (const screen of [window_open(), window_open(true)]) {
    for (let i = 0; i < limits.burst; i++) screen.start(i, url('/api/status'), 'GET', i)
    expect(screen.faults.size).toBe(0)
    screen.start('extra', url('/api/status'), 'GET', limits.burst)
    expect([...screen.faults]).toEqual(['requests'])
  }
})

test('rapid returns do not forget a recording leak, but Follow survives navigation', () => {
  for (const late of [0, 1]) {
    const screen = window_open()
    screen.start(0, url(polls[0]!), 'GET', 0)
    screen.start(1, url(polls[2]!), 'GET', 5)
    screen.visit(url('/draw'), 10)
    screen.visit(url('/s/default'), 20)
    screen.finish(1, 10 + limits.cleanup_ms + late)
    screen.finish(0, 8000)
    expect([...screen.faults]).toEqual(late ? ['lifetime'] : [])
  }
})

test('a late refresh cannot start a lasting read for the previous board', () => {
  for (const address of ['/s/other/draw', '/draw', '/s/default']) {
    const screen = window_open()
    screen.visit(url(address), 1)
    screen.start(1, url('/api/multiplayer/chat?session=default'), 'GET', 2)
    screen.finish(1, 3 + limits.cleanup_ms)
    expect([...screen.faults]).toEqual(address === '/s/other/draw' ? ['lifetime'] : [])
  }
})

test('changing Home screens retires a stalled list, not a pending write', () => {
  const screen = window_open()
  screen.visit(url('/draw'), 0)
  screen.start(0, url('/api/latest'), 'GET', 0)
  screen.start(1, url('/api/whiteboard/event/v2?session=default'), 'POST', 0)
  screen.visit(url('/draw?device=private'), 10)
  screen.sample(1000)
  expect(screen.faults.size).toBe(0)
  screen.visit(url('/draw?at=settings'), 1010)
  screen.sample(1300)
  expect([...screen.faults]).toEqual(['lifetime'])
})

test('a journey needs its own reason, and new journeys must import the guarded test', () => {
  expect(() => exception_check({ check: 'freeze', reason: '  ' })).toThrow()
  const files = [...new Bun.Glob('**/*.e2e.ts').scanSync(import.meta.dir)]
  expect(files.length).toBeGreaterThan(80)
  for (const file of files) {
    const code = readFileSync(import.meta.dir + '/' + file, 'utf8')
    expect(code, file).toMatch(/import \{[^}]*\btest\b[^}]*\} from ['"]\.\/journey['"]/)
  }
})

// Drive the real chat reader, with only the browser clock and its HTTP transport replaced.
// Advance through a late reply even when the network ignored an abort. A stale response
// must never update the next board or restart a loop after its last subscriber left.
test('a refresh and a board switch during a stalled chat leave no work behind', async () => {
  const time = new VirtualTime()
  const screen = window_open()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const browser = {
    document: { hidden: false },
    setTimeout: (callback: () => void, ms: number) => time.timer_add(callback, ms, null),
    clearTimeout: (id: number) => time.timer_remove(id),
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  let started = 0
  let shown = 0
  let aborted = 0
  const ask: NonNullable<Parameters<typeof chat_reader>[3]> = (session, _, signal) => {
    const request = ++started
    screen.start(request, url('/api/whiteboard/chat?session=' + session), 'GET', time.now_ms())
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        aborted++
        screen.finish(request, time.now_ms())
        if (request === 1) resolve(null)
      })
      time.timeout_set(() => {
        screen.finish(request, time.now_ms())
        resolve({ denied: true, startable: [], starting: null })
      }, 8000)
    })
  }
  try {
    const reader = chat_reader('default', true, () => shown++, ask)
    const advance = async (ms: number) => {
      const end = time.now_ms() + ms
      await microtasks_drain()
      while (time.run_next(end)) await microtasks_drain()
    }
    reader.run()
    reader.run()
    await advance(100)
    expect([started, aborted]).toEqual([2, 1])
    screen.visit(url('/draw'), time.now_ms())
    reader.stop()
    await advance(16_000)
    expect([started, aborted, shown, screen.faults.size]).toEqual([2, 2, 0, 0])
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('only embedded reads stay off the network in offline and origin checks', () => {
  for (const origin of ['http://localhost:7123', 'https://board.example']) {
    const scope = (at: string, method = 'GET') => request_scope(new URL(at), origin, method)
    expect(scope('blob:' + origin + '/preview')).toBe('embedded')
    expect(scope('data:image/png;base64,AA==')).toBe('embedded')
    expect(scope('blob:' + origin + '/preview', 'POST')).toBe('board')
    expect(scope(origin + '/api/status')).toBe('board')
    expect(scope(origin + '/api/page-shots', 'PUT')).toBe('board')
    expect(scope('https://board.example.other/api/status')).toBe('external')
    expect(scope('blob:https://board.example.other/picture')).toBe('external')
    expect(scope('blob:http://localhost:71230/picture')).toBe('external')
    expect(scope('blob:null/picture')).toBe('external')
  }
})
