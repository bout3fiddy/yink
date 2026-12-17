// bun run build && BOARD_LATENCY=1 bunx playwright test tests/board_latency.e2e.ts
// Both revisions must make a real connection, show the requested drawing and load every
// thumbnail. Apply the absolute budgets to the candidate and to ordinary journeys.
import { expect, test, type Browser, type BrowserContext, type Page, type Request } from './journey'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { held_path_valid } from '../src/shared/held'
import { child_stop } from './board_child'
import {
  frame_gap_probe,
  home_probe,
  landing_probe,
  picker_probe,
  picture_traffic,
  shot_probe,
  sync_probe,
  visit_probe,
} from './fixtures/latency_probe'
import { profiled, profile_list } from './fixtures/latency_profile'
import { canvas_editor } from './canvas_editor'
import { held_watch, type Held } from './held_watch'
import { strip_open } from './top_strip'

// The job measures the same cases on the same machine. Main can still have the very
// stalls the candidate fixes, so its timings are observations for the comparison.
const benchmark = process.env.BOARD_LATENCY === '1'
const baseline = benchmark && process.env.BOARD_LATENCY_BASELINE === '1'
// The CI comparison selects its own cases for both revisions. Keep real boards on demand.
const real_benchmark = benchmark && process.env.BOARD_LATENCY_BASELINE === undefined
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

// The boards shaped like a person's own (fixtures/latency_real.ts) are made only when asked for.
const real_names = ['atlas', 'ledger']

async function with_host(
  run: (host: Host, evict: () => Promise<void>) => Promise<void>,
  real = false,
  reopen = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'board-latency-'))
  const args = ['tests/fixtures/latency_board.ts', join(root, 'boards'), real ? 'real' : '']
  if (reopen) args.push('reopen')
  const child = spawn('bun', args, {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const lines = createInterface({ input: child.stdout })
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(20_000) })
    const host: Host = JSON.parse(line)
    await run(host, async () => {
      if (!reopen) throw new Error('This host does not close idle boards')
      const answer = once(lines, 'line', { signal: AbortSignal.timeout(10_000) })
      child.stdin.write('close\n')
      const [line] = await answer
      expect(line).toBe('closed')
    })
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

async function pages(page: Page, count: number, bounded = true) {
  await strip_open(page)
  if (!bounded) await page.evaluate(shot_probe)
  await page.evaluate(picker_probe, count)
  await page.locator('.pages-pill__button').tap()
  await page.waitForFunction(() => window.boardLatency.picker, undefined, { timeout: 30_000 })
  const sample = await page.evaluate(() => window.boardLatency.picker!)
  await page.getByRole('button', { name: 'Close pages' }).tap()
  if (bounded && !baseline) {
    expect(sample.gap_ms, JSON.stringify(sample)).toBeLessThan(picker_gap_ms_max)
  }
  return sample
}

// Real boards are observed, not bounded, and watched for longer after the drawing.
type Way = { after_ms?: number; from_home?: boolean; bounded?: boolean; require_upload?: boolean }

async function visit(page: Page, screen: Screen, board: Board, way: Way = {}) {
  const { after_ms, from_home = false, bounded = true } = way
  const stage = screen === 'stage'
  const href = '/s/' + board.id + (stage ? '' : '/draw')
  const link = page.locator('.rail__link[href="' + href + '"]')
  // From a board the list of boards opens from the strip; from Home, from Home's own button.
  if (from_home) await page.locator('.home__boards').tap()
  else {
    await strip_open(page)
    await page.getByRole('button', { name: 'Boards', exact: true }).click()
  }
  await page.evaluate(visit_probe, {
    shape: target(board), stage, session: board.id, after_ms, require_upload: way.require_upload,
  })
  if (stage) await link.click()
  else await link.tap()
  await page.waitForFunction(() => window.boardLatency.visit?.done, undefined, { timeout: 15_000 })
  const sample = await page.evaluate(() => {
    const { session, start, done, ...timings } = window.boardLatency.visit!
    return timings
  })
  expect(sample.message_ms).toBeDefined()
  if (screen === 'paired') expect(sample.live_bytes).toBeGreaterThan(0)
  if (stage && bounded && !baseline) expect(sample.after_gap_ms).toBeLessThan(stage_gap_ms_max)
  if (bounded) return sample
  const pictures = await page.evaluate(picture_traffic, undefined)
  return { ...sample, ...pictures }
}

// A screen of its own, opened at its role's home, with the probes in place.
async function screen_open(browser: Browser, host: Host, screen: Screen) {
  const stage = screen === 'stage'
  const context = await browser.newContext({
    viewport: stage ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    hasTouch: !stage,
    isMobile: !stage,
    ignoreHTTPSErrors: true,
  })
  const samples: object[] = []
  const record = (sample: object) => {
    samples.push(sample)
    console.log(screen, JSON.stringify(sample))
  }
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
  const { visit: _, home: __, ...landed } = await page.evaluate(() => window.boardLatency)
  record(landed)
  await page.evaluate(sync_probe)
  const close = async () => {
    await context.close()
    await test.info().attach(screen + '.json', {
      body: JSON.stringify(samples, null, 2),
      contentType: 'application/json',
    })
  }
  return { page, record, close }
}

async function measure(browser: Browser, host: Host, screen: Screen) {
  const { page, record, close } = await screen_open(browser, host, screen)
  try {
    for (const pass of ['first', 'return']) {
      for (const board of host.boards.filter((one) => !real_names.includes(one.name))) {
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
    await close()
  }
}

// Home, from a board, to what it shows.
async function home(page: Page) {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await page.evaluate(home_probe)
  await page.locator('.rail__place', { hasText: 'Home' }).tap()
  await page.waitForFunction(() => window.boardLatency.home, undefined, { timeout: 15_000 })
  return page.evaluate(() => window.boardLatency.home!)
}

// Boards shaped like a person's own: switching between two in the list, Home and back from it,
// and the list of pages. Each sample stays a while past the drawing for what follows it.
async function measure_real(browser: Browser, host: Host, screen: Screen) {
  const [atlas, ledger] = real_names.map((name) => host.boards.find((one) => one.name === name)!)
  const { page, record, close } = await screen_open(browser, host, screen)
  const way = { after_ms: 1500, bounded: false }
  try {
    for (const [step, board] of [['first', atlas], ['first', ledger], ['return', atlas]] as const) {
      const sample = await profiled(page, step + '-' + board!.name, () =>
        visit(page, screen, board!, {
          ...way,
          require_upload: screen === 'stage' && step === 'first',
        }),
      )
      record({ step, board: board!.name, ...sample })
    }
    if (screen === 'stage') return
    record({ step: 'home', ...(await profiled(page, 'home', () => home(page))) })
    const back = await profiled(page, 'from-home', () =>
      visit(page, screen, ledger!, { ...way, from_home: true }),
    )
    record({ step: 'from home', board: ledger!.name, ...back })
    await visit(page, screen, atlas!, way)
    for (const picker of ['first', 'return']) {
      const sample = await profile_list(page, 'pages-' + picker, () =>
        pages(page, atlas!.pages, false),
      )
      record({ picker, board: atlas!.name, ...sample })
    }
    // Another board and back: a new canvas, whose list finds the pictures this one drew.
    await visit(page, screen, ledger!, way)
    await visit(page, screen, atlas!, way)
    const sample = await profiled(page, 'pages-again', () => pages(page, atlas!.pages, false))
    record({ picker: 'after another board', board: atlas!.name, ...sample })
  } finally {
    await close()
  }
}

// Wait for the stage to finish so the native comparison never competes
// with a second export using the same editor.
async function pictures_ready(stage: Page, board: Board) {
  const count = () => stage.evaluate(async (id) => {
    const response = await fetch('/api/page-shots?session=' + id)
    if (!response.ok) throw new Error('The board could not list its pictures.')
    return Object.keys((await response.json()).pages).length
  }, board.id)
  await expect.poll(count, { timeout: 60_000 }).toBe(board.pages)
}

// The board keeps the pictures of the pages that the Mac draws while nobody is at it, so a
// phone's list draws none of its own.
async function measure_kept(
  browser: Browser, host: Host, screen: Screen, evict?: () => Promise<void>,
) {
  const atlas = host.boards.find((one) => one.name === 'atlas')!
  const mac = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  try {
    const stage = await mac.newPage()
    const started_ms = Date.now()
    await stage.goto(host.local + '/s/' + atlas.id)
    await expect(stage.locator(target(atlas))).toBeVisible()
    await pictures_ready(stage, atlas)
    console.log(screen, JSON.stringify({ kept_by_mac_ms: Date.now() - started_ms }))
    if (evict) {
      await stage.close()
      await evict()
    }
    const { page, record, close } = await screen_open(browser, host, screen)
    try {
      await visit(page, screen, atlas, { after_ms: 1500, bounded: false })
      const editor = await canvas_editor(page)
      const rendered = await editor.evaluateHandle((editor) => {
        const draws = { count: 0 }
        const original = editor.getSvgElement.bind(editor)
        editor.getSvgElement = (...args) => {
          draws.count++
          return original(...args)
        }
        return draws
      })
      for (const picker of ['kept first', 'kept return']) {
        const sample = await profiled(page, picker, () => pages(page, atlas.pages, false))
        record({ picker: evict ? 'reopened ' + picker : picker, board: atlas.name, ...sample })
        expect(sample.shot_reads).toBe(atlas.pages)
        expect(sample.shot_done_ms).toBeLessThanOrEqual(sample.all_ms!)
        expect(await rendered.evaluate((draws) => draws.count)).toBe(0)
      }
    } finally {
      await close()
    }
  } finally {
    await mac.close()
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
function followed_visit(
  stage: Page, phone: Page, board: Board, until: 'upload' | 'switch', label: string,
) {
  return profiled(stage, label + '-stage', () =>
    profiled(phone, label + '-phone', () => follow_sample(stage, phone, board, until)),
  )
}

async function follow_sample(stage: Page, phone: Page, board: Board, until: 'upload' | 'switch') {
  // The small fixture watches a new drawing through its upload. Real boards
  // switch again during export, including a return to a board with a preview.
  const upload = until === 'upload'
  await stage.evaluate((session) => {
    const state = window.boardLatency
    state.frame_gap_ms = 0
    delete state.frame_gap_start
    // Reuse the same socket probe. This screen gets no tap of its own.
    if (!session) return
    state.visit = {
      start: performance.now(), session, connections: 0,
      before_gap_ms: 0, after_gap_ms: 0, live_bytes: 0, board_bytes: 0,
    }
  }, upload ? null : board.id)
  const [seen, sample, preview] = await Promise.all([
    stage.waitForFunction(
      (selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect()
        // The board's picture fading from over the live board stands there no longer.
        const standing = document.querySelector(':not([data-leaving]) > .stage-preview')
        if (box?.width && box.height && !standing) {
          return performance.timeOrigin + performance.now()
        }
        return null
      },
      target(board),
      upload ? { timeout: 15_000 } : {},
    ),
    visit(phone, 'paired', board, upload ? {} : { after_ms: 1500, bounded: false }),
    upload ? stage.waitForResponse((response) => {
      if (response.request().method() !== 'PUT') return false
      const url = new URL(response.url())
      return url.pathname === '/api/drawing.png' && url.searchParams.get('session') === board.id
    }, { timeout: 15_000 }) : undefined,
  ])
  if (preview) expect(preview.ok()).toBe(true)
  const tap = await phone.evaluate(() => performance.timeOrigin + window.boardLatency.visit!.start)
  const stage_ms = Math.round((await seen.jsonValue())! - tap)
  const timing = await stage.evaluate(async ({ tap, upload }) => {
    if (upload) await new Promise(requestAnimationFrame)
    const { frame_gap_ms, frame_gap_start } = window.boardLatency
    if (frame_gap_start === undefined) throw new Error('No desktop frame')
    const gap_at_ms = Math.round(performance.timeOrigin + frame_gap_start - tap)
    const gap = { gap_ms: frame_gap_ms!, gap_at_ms }
    if (upload) return gap
    const visit = window.boardLatency.visit!
    if (visit.sync_ms === undefined || visit.message_ms === undefined) {
      throw new Error('Missing socket or message on the following desktop')
    }
    const start = performance.timeOrigin + visit.start - tap
    const stage_sync_ms = Math.round(start + visit.sync_ms)
    const stage_message_ms = Math.round(start + visit.message_ms)
    return { ...gap, stage_sync_ms, stage_message_ms }
  }, { tap, upload })
  await seen.dispose()
  return { phone_ms: sample.ready_ms, stage_ms, ...timing }
}

async function follow(
  browser: Browser, page: Page, { boards, local, handshake, code }: Host, cpu_slowdown?: number,
) {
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
    if (cpu_slowdown) {
      // Only the two synthetic pages. The eight labels are the control for the dense board.
      for (const screen of [page, phone]) {
        const session = await screen.context().newCDPSession(screen)
        await session.send('Emulation.setCPUThrottlingRate', { rate: cpu_slowdown })
      }
    }
    const selected = cpu_slowdown
      ? boards.filter((b) => ['small', 'dense'].includes(b.name))
      : boards
    if (cpu_slowdown) expect(selected.map((b) => b.name)).toEqual(['small', 'dense'])
    for (const board of selected) {
      const sample = await followed_visit(page, phone, board, 'upload', board.name)
      const { gap_ms: stage_gap_ms, ...rest } = sample
      const row = { board: board.name, cpu_slowdown, ...rest, stage_gap_ms }
      console.log('followed', JSON.stringify(row))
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

if (real_benchmark) {
  test('a phone reopens a board after idle close', async ({ browser }) => {
    await with_host((host, evict) => measure_kept(browser, host, 'paired', evict), true, true)
  })

  test('follow a phone with both CPUs slowed', async ({ browser, page, browserName }) => {
    test.skip(browserName !== 'chromium', 'CPU throttling needs Chromium')
    await with_host((host) => follow(browser, page, host, 7))
  })

  for (const screen of ['paired', 'local'] as const) {
    test('real pages kept by the Mac on ' + screen, async ({ browser }) => {
      await with_host((host) => measure_kept(browser, host, screen), true)
    })
  }

  for (const screen of ['paired', 'local', 'stage'] as const) {
    test('real boards on ' + screen, async ({ browser }) => {
      await with_host((host) => measure_real(browser, host, screen), true)
    })
  }

  // Leave while the previous stage is making its preview. Time the visible drawing on both
  // screens and follow the old export through the switch, including the return to a warm board.
  test('a desktop follows a phone between real boards', async ({ browser }) => {
    await with_host(async (host) => {
      const stage = await screen_open(browser, host, 'stage')
      const phone = await screen_open(browser, host, 'paired')
      try {
        await stage.page.evaluate(frame_gap_probe)
        for (const [step, name] of ['atlas', 'ledger', 'atlas'].entries()) {
          const board = host.boards.find((one) => one.name === name)!
          const label = 'follow-' + step + '-' + name
          const sample = await followed_visit(stage.page, phone.page, board, 'switch', label)
          stage.record({ followed: name, ...sample })
        }
      } finally {
        await phone.close()
        await stage.close()
      }
    }, true)
  })
}

if (real_benchmark) {
  test('a dense stage image matches native export', async ({ page }) => {
    await with_host(async (host) => {
      const ledger = host.boards.find((one) => one.name === 'ledger')!
      const upload = page.waitForResponse((response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/api/drawing.png',
      )
      await page.goto(host.local + '/s/' + ledger.id)
      expect((await upload).ok()).toBe(true)
      await pictures_ready(page, ledger)
      await page.screenshot({ path: test.info().outputPath('overview.png') })
      const { preview_pixels, thumbnail_pixels } = await import('./fixtures/latency_pixels')
      const pixels = await preview_pixels(page, ledger.id)
      const editor = await canvas_editor(page)
      const address = await editor.evaluate(async (editor, session) => {
        const path = '/api/page-shots?session=' + session
        const { pages } = await (await fetch(path)).json()
        const id = editor.getCurrentPageId()
        return path + '&page=' + encodeURIComponent(id) + '&hash=' + pages[id]
      }, ledger.id)
      const shot = await thumbnail_pixels(page, address)
      console.log('stage', JSON.stringify({ step: 'thumbnail', ...shot }))
      expect(shot.ink).toBeGreaterThan(0)
      expect(shot.different).toBe(0)
      console.log('stage', JSON.stringify(pixels))
      expect(pixels.ink).toBeGreaterThan(0)
      expect(pixels.different).toBe(0)
    }, true)
  })
}

if (real_benchmark) {
  test('plain preview labels share styles and match native export', async ({ page }) => {
    await with_host(async (host) => {
      const board = host.boards.find((one) => one.name === 'atlas')!
      await page.goto(host.local + '/s/' + board.id + '/draw')
      await expect(page.locator(target(board))).toBeVisible()
      const { label_pixels } = await import('./fixtures/latency_pixels')
      const result = await label_pixels(page)
      console.log('paired', JSON.stringify(result))
      expect(result.ink).toBeGreaterThan(0)
      expect(result.different).toBe(0)
      expect(result.live_preview).toBe(false)
      expect(result.shared_size).toBeLessThan(result.native_size / 2)
      expect(result.native_reads).toBeGreaterThan(100)
      expect(result.shared_reads).toBeLessThan(result.native_reads / 2)
    }, true)
  })
}
