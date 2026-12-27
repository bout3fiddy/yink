import { test as base, expect, type Page } from '@playwright/test'
import { frame } from '../src/shared/relay_frames'
import { daemons_left } from './board_child'
import { guard_page } from './fixtures/guard_page'
import {
  exception_check, held_questions, limits, network_events, requests,
  type Check, type Exception, type Report,
} from './guards'
import { shared_board_start, type SharedBoard } from './whiteboard_board'

export * from '@playwright/test'

const prefix = '[Yink guard] '
const script = {
  content: '(' + guard_page + ')(' + requests + ',' + held_questions + ',' + JSON.stringify(limits) + ',' +
    JSON.stringify(frame) + ',' + JSON.stringify(prefix) + ')',
}

// A machine that stalls freezes every page on it, and this process too. A freeze says how long
// this process last stood still, so a stalled runner is not taken for a slow page.
const beat_ms = 50
const beat = { at: performance.now(), stall_ms: 0, stalled_at: 0 }
setInterval(() => {
  const now = performance.now()
  const late_ms = now - beat.at - beat_ms
  if (late_ms > 4 * beat_ms) Object.assign(beat, { stall_ms: late_ms, stalled_at: now })
  beat.at = now
}, beat_ms).unref()

function runner_stall(): string {
  if (beat.stall_ms === 0) return ', runner never stalled'
  const ago_ms = performance.now() - beat.stalled_at
  return `, runner stalled ${Math.round(beat.stall_ms)} ms, ${Math.round(ago_ms)} ms ago`
}

function observe(page: Page, report: Report) {
  const meter = network_events(limits, report)
  const time = () => performance.timeOrigin + performance.now()
  // Playwright forgets every old WebSocket when a new main document commits.
  // It need not emit a close event for them. A same-document change, including
  // back/forward and a followed board, must still cancel its own questions.
  const sockets = new Set<ReturnType<typeof held_questions>>()
  let document = ''
  page.on('response', (response) => {
    meter.response(response.request())
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
      document = response.url().split('#')[0]!
    }
  })
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return
    const now = time()
    if (document && frame.url().split('#')[0] === document) {
      meter.document_end(now)
      for (const socket of sockets) socket.close(now)
      sockets.clear()
      document = ''
      meter.visit(new URL(frame.url()), now)
    }
  })
  page.on('request', (request) => {
    meter.start(request, new URL(request.url()), request.method(), time())
  })
  page.on('requestfailed', (request) => meter.finish(request, time(), request.timing()))
  page.on('requestfinished', (request) => meter.finish(request, time(), request.timing()))
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/held') return
    const held = held_questions(meter)
    sockets.add(held)
    socket.on('framesent', ({ payload }) => held.sent(String(payload), time()))
    socket.on('framereceived', ({ payload }) => held.heard(String(payload), time()))
    socket.on('close', () => {
      sockets.delete(held)
      held.close(time())
    })
  })
  page.on('console', (message) => {
    if (message.type() !== 'debug' || !message.text().startsWith(prefix)) return
    const [check, ...words] = message.text().slice(prefix.length).split(' ')
    if (check === 'turn') {
      meter.visit(new URL(words[1]!, 'http://localhost'), Number(words[0]))
      return
    }
    report(check as Check, words.join(' '))
  })
  const sample = () => meter.sample(time())
  page.once('close', sample)
  return sample
}

// A journey often makes its own contexts (even through browser.newPage) and closes them
// before returning. Install before the first navigation, without requesting a default page
// or context. Restore the worker's browser even when a test times out.
type Fixtures = { except?: Exception; guards: void }
type WorkerFixtures = { shared_board: SharedBoard }
export const test = base.extend<Fixtures, WorkerFixtures>({
  except: [undefined, { option: true }],
  shared_board: [async ({}, use) => {
    const shared = await shared_board_start()
    try {
      await use(shared.board)
    } finally {
      shared.close()
    }
  }, { scope: 'worker' }],
  guards: [async ({ browser, except, contextOptions }, use, info) => {
    exception_check(except)
    if (except) info.annotations.push({ type: 'except ' + except.check, description: except.reason })
    const errors = new Map<Check, string>()
    const samples = new Set<() => void>()
    const report: Report = (check, detail) => {
      if (!errors.has(check) && check !== except?.check) errors.set(check, detail)
    }
    // The owner and guest can have identical paths. Number in opening order over the
    // whole journey without exposing the invite or adding a page listener.
    let pages = 0
    const original = browser.newContext
    const reduced = contextOptions.reducedMotion
    browser.newContext = async function (options) {
      const context = await original.call(
        this,
        reduced ? { reducedMotion: reduced, ...options } : options,
      )
      context.on('page', (page) => {
        const index = ++pages
        const sample = observe(page, (check, detail) => {
          if (check === 'freeze') detail = `page ${index} of ${pages}, ${detail}${runner_stall()}`
          report(check, detail)
        })
        samples.add(sample)
        page.once('close', () => samples.delete(sample))
      })
      await context.addInitScript(script)
      return context
    }
    try {
      await use()
    } finally {
      browser.newContext = original
      for (const sample of samples) sample()
      expect(daemons_left(), 'Disposable boards still running after this journey').toEqual([])
    }
    // Measure the previous revision with the very same instrumentation. An existing
    // fault there must not stop us measuring whether the candidate has fixed it.
    const baseline = info.file.endsWith('/board_latency.e2e.ts') &&
      process.env.BOARD_LATENCY === '1' && process.env.BOARD_LATENCY_BASELINE === '1'
    if (baseline) {
      for (const [check, detail] of errors) console.log('Baseline', check, detail)
    } else {
      expect([...errors.entries()], 'Journey budgets exceeded').toEqual([])
    }
  }, { auto: true }],
})
