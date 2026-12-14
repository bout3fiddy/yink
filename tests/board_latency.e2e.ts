// bun run build && BOARD_LATENCY=1 bunx playwright test tests/board_latency.e2e.ts
// Only a real connection, the requested drawing on screen and fully loaded page thumbnails
// count as a sample. Timings are observations, but for generous ceilings on the stalls fixed
// after 9e02d83, so that none comes back unseen (tests/board_latency.md).
import { expect, test, type Browser, type Page, type Request } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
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

// The timings run on demand. The one check below them runs with every journey.
const benchmark = process.env.BOARD_LATENCY === '1'
const on_demand = 'Run the latency benchmark on demand'
// The loopback handshake uses a test certificate, including for its worker.
test.use({ trace: 'off', launchOptions: { args: ['--ignore-certificate-errors'] } })

// A dense stage missed frames for 1.0 to 1.4 s while it drew its image, as it opened or
// followed a phone to it, and the list of pages held a phone's frames for 0.2 to 0.25 s while
// it drew the pictures. Each is now under 0.2 s. The time a following desktop takes to turn is
// also held up by its open requests (talk_watch.tsx), so it is observed, not bounded, here.
const stage_gap_ms_max = 600
const picker_gap_ms_max = 150
const follow_window_ms = 3_000

type Board = { id: string; name: string; pages: number; labels: number }
type Host = { boards: Board[]; local: string; handshake: string; code: string }
type Screen = 'paired' | 'local' | 'stage'

async function with_host(run: (host: Host) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'board-latency-'))
  const child = spawn('bun', ['tests/fixtures/latency_board.ts', join(root, 'boards')], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const lines = createInterface({ input: child.stdout })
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
  expect(sample.gap_ms).toBeLessThan(picker_gap_ms_max)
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
  if (stage) expect(sample.after_gap_ms).toBeLessThan(stage_gap_ms_max)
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

for (const screen of ['paired', 'local', 'stage'] as const) {
  test('board latency on ' + screen, async ({ browser }) => {
    test.skip(!benchmark, on_demand)
    await with_host((host) => measure(browser, host, screen))
  })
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

for (const scenario of ['two windows', 'three windows', 'quick switches']) {
  test('presentation requests with ' + scenario, async ({ context }) => {
    test.skip(!benchmark, on_demand)
    await with_host(async ({ boards, local }) => {
      const first = boards[0]!
      const open = async () => {
        const page = await context.newPage()
        await page.goto(local + '/s/' + first.id)
        await expect(page.locator(target(first))).toBeVisible()
        return page
      }
      const sample = async (page: Page, step: string) => {
        // Let startup reads finish and the stage's background watches settle.
        await page.waitForTimeout(1100)
        const pending = [...requests.values()]
        const timing = await page.evaluate(status_probe)
        console.log(scenario, step, JSON.stringify({ pending, ...timing }))
        expect(timing.status).toBe(200)
      }
      const requests = new Map<Request, string>()
      context.on('request', (request) => requests.set(request, new URL(request.url()).pathname))
      context.on('requestfinished', (request) => requests.delete(request))
      context.on('requestfailed', (request) => requests.delete(request))
      const page = await open()
      await sample(page, 'single')
      if (scenario.endsWith('windows')) {
        const others = [await open()]
        if (scenario === 'three windows') others.push(await open())
        await sample(others.at(-1)!, others.length === 1 ? 'both' : 'all three')
        await page.close()
        await sample(others[0]!, others.length === 1 ? 'single again' : 'two again')
      } else {
        for (const name of ['page', 'history', 'book', first.name]) {
          const board = boards.find((candidate) => candidate.name === name)!
          await page.getByRole('button', { name: 'Boards', exact: true }).click()
          await page.locator('.rail__link[href="/s/' + board.id + '"]').click()
          await expect(page.locator(target(board))).toBeVisible()
          // Leave before the next preview starts, after the new watches have subscribed.
          await page.waitForTimeout(140)
        }
        await sample(page, 'after four switches')
      }
    })
  })
}

// Both contexts run on this machine. Add each document's time origin before comparing
// the phone's pointer down to the first drawing frame on the following desktop.
test('paired phone with following stage', async ({ browser, page }) => {
  test.skip(!benchmark, on_demand)
  await with_host(async ({ boards, local, handshake, code }) => {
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
        const [seen, sample] = await Promise.all([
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
        ])
        const tap = await phone.evaluate(
          () => performance.timeOrigin + window.boardLatency.visit!.start,
        )
        const stage_ms = Math.round((await seen.jsonValue())! - tap)
        // The desktop draws its image of the board a little after it turns to it.
        await page.evaluate((ms) => new Promise((done) => setTimeout(done, ms)), follow_window_ms)
        const stage_gap_ms = await page.evaluate(() => window.boardLatency.frame_gap_ms!)
        console.log(
          'followed',
          JSON.stringify({ board: board.name, phone_ms: sample.ready_ms, stage_ms, stage_gap_ms }),
        )
        await seen.dispose()
        expect(stage_gap_ms).toBeLessThan(stage_gap_ms_max)
      }
    } finally {
      await phone.close()
    }
  })
})

// Two presentation windows of one board, as a person keeps one on each screen. Each keeps its
// chat, where the person is, and the take being recorded as questions the board holds for up to
// eight seconds. Held over http, they took all six of the browser's connections to the board,
// and a plain request waited 5.5 s for one. Generous: the request takes milliseconds.
const two_windows_status_ms_max = 2000

test('two presentation windows leave other requests a connection', async ({ context }) => {
  await with_host(async ({ boards, local }) => {
    const first = boards[0]!
    const held = (path: string) => /wait=1|\/api\/(follow|todos)\?since=/.test(path)
    const windows: { page: Page; asked: Held[] }[] = []

    while (windows.length < 2) {
      const page = await context.newPage()
      windows.push({ page, asked: held_watch(page, held) })
      await page.goto(local + '/s/' + first.id)
      await expect(page.locator(target(first))).toBeVisible()
    }

    // Each window's chat, follow and recording questions are with the board, waiting.
    for (const { asked } of windows) {
      const waiting = () => asked.filter((one) => one.text === null).length
      await expect.poll(waiting).toBeGreaterThanOrEqual(3)
    }

    const timing = await windows[1]!.page.evaluate(status_probe)
    expect(timing.status).toBe(200)
    expect(timing.total_ms).toBeLessThan(two_windows_status_ms_max)
  })
})
