// bun run build && BOARD_LATENCY=1 bunx playwright test tests/board_latency.e2e.ts
// Both revisions must make a real connection, show the requested drawing and load every
// thumbnail. Apply the absolute budgets to the candidate and to ordinary journeys.
import { expect, test, type Browser, type BrowserContext, type Page, type Request } from './journey'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { held_path_valid } from '../src/shared/held'
import { child_stop } from './board_child'
import {
  frame_gap_probe,
  landing_probe,
  picker_probe,
  sync_probe,
  visit_probe,
} from './fixtures/latency_probe'
import { held_watch, type Held } from './held_watch'
import { strip_open } from './top_strip'

// The job measures the same cases on the same machine. Main can still have the very
// stalls the candidate fixes, so its timings are observations for the comparison.
const benchmark = process.env.BOARD_LATENCY === '1'
const baseline = benchmark && process.env.BOARD_LATENCY_BASELINE === '1'
// The loopback handshake uses a test certificate, including for its worker.
test.use({ trace: 'off', launchOptions: { args: ['--ignore-certificate-errors'] } })

// A dense stage missed frames for 1.0 to 1.4 s while it drew its image, as it opened or
// followed a phone to it, and the list of pages held a phone's frames for 0.2 to 0.25 s while
// it drew the pictures. Each is now under 0.2 s. The time a following desktop takes to turn is
// also held up by its open requests (talk_watch.tsx), so it is observed, not bounded, here.
const stage_gap_ms_max = 600
const picker_gap_ms_max = 150

type Board = { id: string; name: string; pages: number; labels: number }
type Host = { boards: Board[]; local: string; handshake: string; code: string }
type Screen = 'paired' | 'local' | 'stage'

async function with_host(run: (host: Host) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'board-latency-'))
  const child = spawn('bun', ['tests/fixtures/latency_board.ts', join(root, 'boards')], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const lines = createInterface({ input: child.stdout, signal: AbortSignal.timeout(20_000) })
    const line = await lines[Symbol.asyncIterator]().next()
    if (line.done) throw new Error('Latency host exited before startup')
    const host: Host = JSON.parse(line.value)
    await run(host)
  } finally {
    await child_stop(child)
    rmSync(root, { recursive: true, force: true })
  }
}

function target(board: Board) {
  return (
    '[data-shape-id="shape:scene-' + board.name + '-' + (board.pages - 1) + '-0"] .tl-rich-text'
  )
}

async function pages(page: Page, count: number) {
  await strip_open(page)
  await page.evaluate(picker_probe, count)
  await page.locator('.pages-pill__button').tap()
  await page.waitForFunction(() => window.boardLatency.picker, undefined, { timeout: 30_000 })
  const sample = await page.evaluate(() => window.boardLatency.picker!)
  await page.getByRole('button', { name: 'Close pages' }).tap()
  if (!baseline) expect(sample.gap_ms, JSON.stringify(sample)).toBeLessThan(picker_gap_ms_max)
  return sample
}

async function visit(page: Page, screen: Screen, board: Board) {
  const stage = screen === 'stage'
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const link = page.locator('.rail__link[href="/s/' + board.id + (stage ? '' : '/draw') + '"]')
  await page.evaluate(visit_probe, { shape: target(board), stage, session: board.id })
  if (stage) await link.click()
  else await link.tap()
  await page.waitForFunction(() => window.boardLatency.visit?.done, undefined, { timeout: 15_000 })
  const sample = await page.evaluate(() => {
    const { session, start, done, ...timings } = window.boardLatency.visit!
    return timings
  })
  expect(sample.message_ms).toBeDefined()
  if (screen === 'paired') expect(sample.live_bytes).toBeGreaterThan(0)
  if (stage && !baseline) expect(sample.after_gap_ms).toBeLessThan(stage_gap_ms_max)
  return sample
}

async function measure(browser: Browser, host: Host, screen: Screen) {
  const stage = screen === 'stage'
  const context = await browser.newContext({
    viewport: stage ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    hasTouch: !stage,
    isMobile: !stage,
    ignoreHTTPSErrors: true,
  })
  const samples: object[] = []
  function record(sample: object) {
    samples.push(sample)
    console.log(screen, JSON.stringify(sample))
  }
  try {
    const page = await context.newPage()
    await page.addInitScript(landing_probe)
    const url =
      screen === 'paired'
        ? host.handshake + '/draw?device=' + host.code
        : host.local + (stage ? '/s/default' : '/draw')
    await page.goto(url)
    await page.waitForFunction(() => window.boardLatency.shell_ms !== undefined, undefined, {
      timeout: 15_000,
    })
    if (screen === 'paired')
      await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open')
    record(await page.evaluate(() => window.boardLatency))
    await page.evaluate(sync_probe)
    for (const pass of ['first', 'return']) {
      for (const board of host.boards) {
        const sample = await visit(page, screen, board)
        record({ pass, board: board.name, pages: board.pages, labels: board.labels, ...sample })
        if (screen === 'paired' && board.name === 'book' && pass === 'first') {
          for (const picker of ['first', 'return']) {
            record({ picker, pages: board.pages, ...(await pages(page, board.pages)) })
          }
        }
      }
    }
  } finally {
    await context.close()
    await test.info().attach(screen + '.json', {
      body: JSON.stringify(samples, null, 2),
      contentType: 'application/json',
    })
  }
}

// A small, uncached read separates time waiting for a browser connection from time
// waiting for the host. Count requests still open when this read starts.
async function status_probe() {
  const url = new URL('/api/status?server=1&probe=' + performance.now(), location.href).href
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) })
  await response.text()
  await new Promise(requestAnimationFrame)
  const entry = performance.getEntriesByName(url)[0] as PerformanceResourceTiming
  return {
    status: response.status,
    protocol: entry.nextHopProtocol,
    queued_ms: Math.round(entry.requestStart - entry.startTime),
    first_byte_ms: Math.round(entry.responseStart - entry.requestStart),
    total_ms: Math.round(entry.duration),
  }
}

type Stage = { page: Page; asked: Held[] }

async function stage_open(context: BrowserContext, local: string, board: Board): Promise<Stage> {
  const page = await context.newPage()
  const asked = held_watch(page, held_path_valid)
  await page.goto(local + '/s/' + board.id)
  await expect(page.locator(target(board))).toBeVisible()
  return { page, asked }
}

// Follow belongs to the window. Chat and recording must be new for each visit, even
// when returning to the first board with an old request for it still outstanding.
async function subscribed(asked: Held[], board: Board, start = 0) {
  const paths = () => asked.flatMap(({ path, text }, index) => {
    if (text !== null) return []
    const { pathname, searchParams } = new URL(path, 'http://localhost')
    if (pathname === '/api/follow') return [pathname]
    if (index < start || searchParams.get('session') !== board.id) return []
    // The first recording read (rev=-1) is answered immediately.
    return searchParams.get('rev') === '-1' ? [] : [pathname]
  })
  const watches = ['/api/follow', '/api/whiteboard/chat', '/api/whiteboard/take/now']
  await expect.poll(paths, { intervals: [25, 50, 100] }).toEqual(expect.arrayContaining(watches))
}

async function presentation(context: BrowserContext, { local, boards }: Host, scenario: string) {
  const first = boards[0]!
  const requests = new Map<Request, string>()
  context.on('request', (request) => requests.set(request, new URL(request.url()).pathname))
  context.on('requestfinished', (request) => requests.delete(request))
  context.on('requestfailed', (request) => requests.delete(request))
  const sample = async (page: Page, step: string) => {
    const pending = [...requests.values()]
    const timing = await page.evaluate(status_probe)
    console.log(scenario, step, JSON.stringify({ pending, ...timing }))
    expect(timing.status).toBe(200)
  }
  const { page, asked } = await stage_open(context, local, first)
  await subscribed(asked, first)
  await sample(page, 'single')
  if (scenario.endsWith('windows')) {
    const others = [await stage_open(context, local, first)]
    if (scenario === 'three windows') others.push(await stage_open(context, local, first))
    const windows = [asked, ...others.map((other) => other.asked)]
    await Promise.all(windows.map((questions) => subscribed(questions, first)))
    await sample(others.at(-1)!.page, others.length === 1 ? 'both' : 'all three')
    await page.close()
    await sample(others[0]!.page, others.length === 1 ? 'single again' : 'two again')
  } else {
    for (const name of ['page', 'history', 'book', first.name]) {
      const board = boards.find((candidate) => candidate.name === name)!
      const start = asked.length
      await page.getByRole('button', { name: 'Boards', exact: true }).click()
      await page.locator('.rail__link[href="/s/' + board.id + '"]').click()
      await expect(page.locator(target(board))).toBeVisible()
      await subscribed(asked, board, start)
    }
    await sample(page, 'after four switches')
  }
}

// Both contexts run on this machine. Add each document's time origin before comparing
// the phone's pointer down to the first drawing frame on the following desktop.
async function follow(browser: Browser, page: Page, { boards, local, handshake, code }: Host) {
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    ignoreHTTPSErrors: true,
  })
  try {
    await page.addInitScript(landing_probe)
    await page.goto(local + '/s/default')
    await expect(page.getByRole('button', { name: 'Open on a phone or tablet' })).toBeVisible()
    await page.evaluate(frame_gap_probe)
    await phone.addInitScript(landing_probe)
    await phone.goto(handshake + '/draw?device=' + code)
    await expect(phone.locator('html')).toHaveAttribute('data-board-line', 'open')
    await phone.evaluate(sync_probe)
    for (const board of boards) {
      await page.evaluate(() => (window.boardLatency.frame_gap_ms = 0))
      const [seen, sample, preview] = await Promise.all([
        page.waitForFunction(
          (selector) => {
            const box = document.querySelector(selector)?.getBoundingClientRect()
            if (box?.width && !document.querySelector('.stage-preview')) {
              return performance.timeOrigin + performance.now()
            }
            return null
          },
          target(board),
          { timeout: 15_000 },
        ),
        visit(phone, 'paired', board),
        // Every drawing here is new. Observe the export through its actual upload,
        // even on a machine that takes longer than the old three-second window.
        page.waitForResponse((response) => {
          if (response.request().method() !== 'PUT') return false
          const url = new URL(response.url())
          return url.pathname === '/api/drawing.png' && url.searchParams.get('session') === board.id
        }, { timeout: 15_000 }),
      ])
      expect(preview.ok()).toBe(true)
      const tap = await phone.evaluate(
        () => performance.timeOrigin + window.boardLatency.visit!.start,
      )
      const stage_ms = Math.round((await seen.jsonValue())! - tap)
      const stage_gap_ms = await page.evaluate(() => new Promise<number>((resolve) => {
        requestAnimationFrame(() => resolve(window.boardLatency.frame_gap_ms!))
      }))
      console.log(
        'followed',
        JSON.stringify({ board: board.name, phone_ms: sample.ready_ms, stage_ms, stage_gap_ms }),
      )
      await seen.dispose()
      if (!baseline) expect(stage_gap_ms).toBeLessThan(stage_gap_ms_max)
    }
  } finally {
    await phone.close()
  }
}

if (benchmark) {
  // A fresh host per sample keeps one screen's warm previews out of another's first visit.
  for (const screen of ['paired', 'local', 'stage'] as const) {
    test('board latency on ' + screen, async ({ browser }) => {
      await with_host((host) => measure(browser, host, screen))
    })
  }
  for (const scenario of ['two windows', 'three windows', 'quick switches']) {
    test('presentation requests with ' + scenario, async ({ context }) => {
      await with_host((host) => presentation(context, host, scenario))
    })
  }
  test('paired phone with following stage', async ({ browser, page }) => {
    await with_host((host) => follow(browser, page, host))
  })
} else {
  // Two sets of held questions used to fill all six HTTP connections. Keep this small
  // regression in both regular shards. A status read took 5.5 seconds before the fix.
  const two_windows_status_ms_max = 2000
  test('two presentation windows leave other requests a connection', async ({ context }) => {
    await with_host(async ({ boards, local }) => {
      const first = boards[0]!
      const a = await stage_open(context, local, first)
      const b = await stage_open(context, local, first)
      await Promise.all([subscribed(a.asked, first), subscribed(b.asked, first)])
      const timing = await b.page.evaluate(status_probe)
      expect(timing.status).toBe(200)
      expect(timing.total_ms).toBeLessThan(two_windows_status_ms_max)
    })
  })
}
