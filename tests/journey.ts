import { test as base, expect, type Page } from '@playwright/test'
import { frame } from '../src/shared/relay_frames'
import { guard_page } from './fixtures/guard_page'
import {
  exception_check, held_questions, limits, requests, type Check, type Exception, type Report,
} from './guards'

export * from '@playwright/test'

const prefix = '[Yink guard] '
const script = {
  content: '(' + guard_page + ')(' + requests + ',' + JSON.stringify(limits) + ',' +
    JSON.stringify(frame) + ',' + JSON.stringify(prefix) + ')',
}

function observe(page: Page, report: Report) {
  const meter = requests(limits, report)
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) meter.visit(new URL(frame.url()), performance.now())
  })
  page.on('request', (request) => {
    meter.start(request, new URL(request.url()), request.method(), performance.now())
  })
  page.on('requestfailed', (request) => meter.finish(request, performance.now()))
  page.on('requestfinished', (request) => meter.finish(request, performance.now()))
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/held') return
    const held = held_questions(meter)
    socket.on('framesent', ({ payload }) => held.sent(String(payload), performance.now()))
    socket.on('framereceived', ({ payload }) => held.heard(String(payload), performance.now()))
    socket.on('close', () => held.close(performance.now()))
  })
  page.on('console', (message) => {
    if (message.type() !== 'debug' || !message.text().startsWith(prefix)) return
    const [check, ...words] = message.text().slice(prefix.length).split(' ')
    report(check as Check, words.join(' '))
  })
  const sample = () => meter.sample(performance.now())
  page.once('close', sample)
  return sample
}

// A journey often makes its own contexts (even through browser.newPage) and closes them
// before returning. Install before the first navigation, without requesting a default page
// or context. Restore the worker's browser even when a test times out.
type Fixtures = { except?: Exception; guards: void }
export const test = base.extend<Fixtures>({
  except: [undefined, { option: true }],
  guards: [async ({ browser, except }, use, info) => {
    exception_check(except)
    if (except) info.annotations.push({ type: 'except ' + except.check, description: except.reason })
    const errors = new Map<Check, string>()
    const samples = new Set<() => void>()
    const report: Report = (check, detail) => {
      if (!errors.has(check) && check !== except?.check) errors.set(check, detail)
    }
    const original = browser.newContext
    browser.newContext = async function (options) {
      const context = await original.call(this, options)
      context.on('page', (page) => {
        const sample = observe(page, report)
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
    }
    expect([...errors.entries()], 'Journey budgets exceeded').toEqual([])
  }, { auto: true }],
})
