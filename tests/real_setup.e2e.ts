// Both desktop windows share Chromium's six connections. A phone pairs over the
// loopback handshake, then visits the same boards over a slower direct line.
import type { Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { child_stop } from './board_child'
import { canvas_editor } from './canvas_editor'
import {
  frame_gap_probe, landing_probe, sync_probe, visit_probe,
} from './fixtures/latency_probe'
import { profiled } from './fixtures/latency_profile'
import {
  archive_labels, desktop_install, desktop_sample, desktop_start,
} from './fixtures/latency_setup'
import { phone_line } from './fixtures/phone_line'
import { archive_illustrate } from './fixtures/real_media'
import { limits } from './guards'
import { expect, test as journey } from './journey'
import { strip_open } from './top_strip'
import { draw, pen_take } from './whiteboard_board'

type Board = { id: string; name: string; pages: number }
type Host = { boards: Board[]; local: string; handshake: string; code: string }
const wifi = { latency_ms: 35, bytes_sec: 2 * 1024 * 1024 }

const test = journey.extend<{}, { host: Host }>({
  host: [async ({ browserName }, use) => {
    const root = mkdtempSync(join(tmpdir(), 'yink-phone-'))
    const child = spawn('bun', ['tests/fixtures/latency_board.ts', join(root, 'boards')], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, YINK_TEST_HANDSHAKE: browserName === 'webkit' ? 'wifi' : '' },
    })
    try {
      const lines = createInterface({ input: child.stdout, signal: AbortSignal.timeout(20_000) })
      const line = await lines[Symbol.asyncIterator]().next()
      if (line.done) throw new Error('No latency host after 20 seconds')
      const host: Host = JSON.parse(line.value)
      const archive = host.boards.find((board) => board.name === 'archive')!
      await archive_illustrate(root, archive.id)
      await use(host)
    } finally {
      await child_stop(child)
      rmSync(root, { recursive: true, force: true })
    }
  }, { scope: 'worker' }],
})

// A test certificate for the handshake, including its service worker. Keep the
// pairing code out of recordings.
test.use({
  trace: 'off',
  actionTimeout: 10_000,
  navigationTimeout: 10_000,
  viewport: { width: 1440, height: 900 },
  launchOptions: { args: ['--ignore-certificate-errors'] },
})

async function pair(phone: Page, host: Host, chromium: boolean) {
  await phone.addInitScript(landing_probe)
  await phone.addInitScript(phone_line, wifi)
  if (chromium) {
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Network.enable')
    // A global rule also throttles P2P, charging the phone's direct line twice.
    await cdp.send('Network.emulateNetworkConditionsByRule', {
      offline: false,
      matchedNetworkConditions: [{
        urlPattern: host.handshake + '/*',
        latency: wifi.latency_ms,
        downloadThroughput: wifi.bytes_sec,
        uploadThroughput: wifi.bytes_sec / 2,
      }],
    })
  }
  await phone.goto(host.handshake + '/draw?device=' + host.code)
  await expect(phone.locator('html')).toHaveAttribute('data-board-line', 'open')
  await phone.evaluate(sync_probe)
}

const slow_media = process.env.BOARD_LATENCY === '1' && process.env.BOARD_SLOW_MEDIA === '1'

// Keep just the paired worker's media reads waiting. The phone must still
// switch, dismiss the list and send ink, under the usual request limits.
function delay_media() {
  const count = { picture: 0, video: 0 }
  const load = window.fetch
  window.fetch = (async (input, init) => {
    const path = String(input)
    const picture = path.startsWith('/api/picture?')
    if (picture || path.startsWith('/api/video?')) {
      count[picture ? 'picture' : 'video']++
      await new Promise((done) => setTimeout(done, 900))
    }
    return load(input, init)
  }) as typeof window.fetch
  return count
}

async function visit(phone: Page, desktop: Page[], board: Board, step: string) {
  const id = `shape:scene-${board.name}-${board.pages - 1}-0`
  const shape = `.surface .tl-shape[data-shape-id="${id}"] .tl-rich-text`
  await strip_open(phone)
  await phone.getByRole('button', { name: 'Boards', exact: true }).tap()
  await phone.evaluate(visit_probe, { shape, stage: false, session: board.id })
  await Promise.all(desktop.map((page) => page.evaluate(desktop_start, board.id)))
  const labels = board.name === 'archive'
    ? await Promise.all([...desktop, phone].map((page) => page.evaluateHandle(archive_labels)))
    : []
  // Move on as soon as the drawing arrives. The previous board's watches would
  // otherwise finish before the next switch, hiding a leak.
  await phone.locator(`.rail__link[href="/s/${board.id}/draw"]`).tap()
  const following = desktop.map(async (page) => {
    const visible = await page.waitForFunction((selector) => {
      const box = document.querySelector(selector)?.getBoundingClientRect()
      if (!box || !box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) return
      if (box.left < innerWidth && box.right > 0) return performance.timeOrigin + performance.now()
    }, shape, { timeout: 10_000 })
    await expect(page.locator(shape)).toBeInViewport()
    return visible.jsonValue()
  })
  const [shown, { sample, tap }] = await Promise.all([
    Promise.all(following),
    phone.waitForFunction(() => {
      const sample = window.boardLatency.visit!
      if (sample?.ready_ms === undefined) return
      return { sample, tap: performance.timeOrigin + sample.start }
    }, undefined, { timeout: 10_000 }).then(async (value) => (await value.jsonValue())!),
  ])
  const delays = shown.map((time) => Math.round(time! - tap))
  const { sync_ms, message_ms, ready_ms, before_gap_ms } = sample
  const visit = { step, board: board.name, sync_ms, message_ms, ready_ms, before_gap_ms }
  const [stage, draw] = await Promise.all(desktop.map((page) => page.evaluate(desktop_sample, tap)))
  console.log('paired', JSON.stringify({
    ...visit, stage_ms: delays[0], draw_ms: delays[1],
    stage_sync_ms: stage!.sync, stage_message_ms: stage!.message, stage_gap_ms: stage!.gap,
    draw_sync_ms: draw!.sync, draw_message_ms: draw!.message, draw_gap_ms: draw!.gap,
  }))
  if (labels.length) {
    const counts = await Promise.all(labels.map((label) => label.evaluate((stop) => stop())))
    await Promise.all(labels.map((label) => label.dispose()))
    console.log('Archive layouts in presentation, drawing, phone', JSON.stringify(counts))
    for (const count of counts) expect(count.shown).toBeGreaterThan(0)
    expect(counts.map((count) => count.hidden)).toEqual([0, 0, 0])
  }
  expect(Math.min(...delays)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...delays)).toBeLessThan(2000)
  expect(sample.message_ms).toBeDefined()
  expect(sample.live_bytes).toBeGreaterThan(0)
  if (board.name === 'archive') {
    const bytes = sample.live_bytes + sample.board_bytes
    console.log('Illustrated board to first frame', bytes, 'bytes in', sample.ready_ms, 'ms')
  }
}

// Opening the list used to start ten SVG exports, oldest first, continuing even
// after closing it. Count the expensive operation at its source, including work
// after dismissal. A cheaper renderer can avoid editor.toImage altogether.
async function pages(phone: Page) {
  await strip_open(phone)
  const editor = await canvas_editor(phone)
  const current = '.pages__item[data-here="true"] .pages__shot img'
  const work = await editor.evaluateHandle((editor, current) => {
    const count = { started: 0, closed: 0, active: 0 }
    const render = editor.toImage.bind(editor)
    editor.toImage = (...args) => {
      const image = document.querySelector<HTMLImageElement>(current)
      if (!image?.complete || !image.naturalWidth) count.started++
      if (!document.querySelector('.pages__items')) count.closed++
      count.active++
      return render(...args).finally(() => { count.active-- })
    }
    return count
  }, current)
  await phone.getByRole('button', { name: /^Pages/ }).tap()
  await phone.waitForFunction(({ current, work }) => {
    const image = document.querySelector<HTMLImageElement>(current)
    return work.started > 3 || (image?.complete && image.naturalWidth)
  }, { current, work }, { timeout: 10_000 })
  // Still dismiss the list and draw if it did too much work.
  const { started } = await work.jsonValue()
  expect.soft(started, 'exports before the current page').toBeLessThanOrEqual(3)
  await expect.soft(phone.locator(current)).toBeInViewport({ timeout: 3000 })
  await phone.getByRole('button', { name: 'Close pages' }).tap()
  return work
}

// Separate ink missing locally, a lost sync and a stroke outside the
// camera. Collect counts only on failure, never a drawing or an address.
async function stroke_seen(phone: Page, stage: Page, board: Page) {
  const screens = Object.entries({ phone, stage, board })
  const ink = '.surface .tl-shape[data-shape-type="draw"]'
  try {
    await Promise.all(screens.map(([name, screen]) =>
      expect(screen.locator(ink), name + ' shows the stroke').toBeInViewport(),
    ))
  } catch (error) {
    await Promise.all(screens.map(async ([name, screen]) => {
      if (screen.isClosed()) return
      const editor = await canvas_editor(screen).catch(() => null)
      if (!editor) return
      const counts = await editor.evaluate((editor) => ({
        tool: editor.getCurrentToolId(),
        page: editor.getCurrentPageId(),
        here: editor.getCurrentPageShapes().filter((shape) => shape.type === 'draw').length,
        total: editor.store.allRecords().filter((r) =>
          r.typeName === 'shape' && r.type === 'draw',
        ).length,
      }))
      console.log('Stroke', name, counts)
      await editor.dispose()
    }))
    throw error
  }
}

test('two desktops follow a paired phone switching boards and drawing', async ({
  host, browser, browserName, context, page: stage,
}) => {
  const chromium = browserName === 'chromium'
  const board = await context.newPage()
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    ignoreHTTPSErrors: true,
  })
  try {
    await Promise.all([
      stage.goto(host.local + '/s/default'),
      board.goto(host.local + '/s/default/draw'),
      test.step('Pair the phone', () => pair(phone, host, chromium)),
    ])
    await expect(stage.getByRole('button', { name: 'Open on a phone or tablet' })).toBeVisible()
    await expect(board.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
    const held = slow_media ? await phone.evaluateHandle(delay_media) : null
    const desktop = [stage, board]
    await Promise.all(desktop.map(desktop_install))
    const boards = chromium ? ['small', 'dense', 'page', 'small', 'archive'] : ['small', 'archive']
    for (const [index, name] of boards.entries()) {
      const step = (slow_media ? 'media-' : 'setup-') + (index + 1)
      await test.step('Follow ' + name, () =>
        profiled(phone, step + '-' + name, () =>
          visit(phone, desktop, host.boards.find((board) => board.name === name)!, step),
        ),
      )
    }
    await expect(phone.locator('.surface .tl-shape[data-shape-type="image"]')).toHaveCount(2)
    await expect(phone.locator('.surface .board-video__play')).toBeVisible()
    await profiled(phone, 'pages-to-stroke', async () => {
      const work = await test.step('Open Pages and dismiss it', () => pages(phone))
      await pen_take(phone)
      if (chromium) await draw(phone)
      else {
        await phone.mouse.move(280, 290)
        await phone.mouse.down()
        await phone.mouse.move(340, 335, { steps: 6 })
        await phone.mouse.up()
      }
      await stroke_seen(phone, stage, board)
      if (held) {
        const { picture, video } = await held.jsonValue()
        expect(picture).toBeGreaterThanOrEqual(2)
        expect(video).toBeGreaterThan(0)
        await held.dispose()
      }
      // Let an export already running at dismissal finish and yield to the list.
      // Otherwise an export slower than the stroke can conceal an unwanted next one.
      await phone.waitForFunction(
        (work) => work.closed > 0 || !work.active, work, { timeout: 10_000 },
      )
      const closed = await work.evaluate((work) =>
        new Promise<number>((resolve) => requestAnimationFrame(() => resolve(work.closed))),
      )
      expect(closed, 'exports started after Pages closed').toBe(0)
    })
  } finally {
    await phone.close()
  }
})

// Long individual notes can cost more to paint than hundreds of short
// labels. Observe each upload and the worst frame while nobody is drawing.
if (process.env.BOARD_LATENCY === '1') {
  test('the Mac prepares an illustrated archive at rest', async ({ host, page }) => {
    const archive = host.boards.find((one) => one.name === 'archive')!
    const uploaded = new Map<string, string>()
    const started = Date.now()
    const done = new Promise<void>((resolve) => {
      page.on('response', (response) => {
        if (!response.ok() || response.request().method() !== 'PUT') return
        const url = new URL(response.url())
        if (url.pathname !== '/api/page-shots') return
        const id = url.searchParams.get('page')
        if (id && url.searchParams.get('session') === archive.id) uploaded.set(id, url.href)
        if (uploaded.size === archive.pages) resolve()
      })
    })
    await page.addInitScript(landing_probe)
    await page.goto(host.local + '/s/' + archive.id)
    await expect(page.locator('.surface .board-video__play')).toBeVisible()
    await page.evaluate(frame_gap_probe)
    await profiled(page, 'archive-keeper', () => done)
    const gap_ms = await page.evaluate(() => window.boardLatency.frame_gap_ms!)
    const kept_by_mac_ms = Date.now() - started
    const { thumbnail_pixels } = await import('./fixtures/latency_pixels')
    const pixels = await thumbnail_pixels(page, uploaded.get('page:page')!)
    console.log('stage', JSON.stringify({ board: 'archive', kept_by_mac_ms, gap_ms, ...pixels }))
    expect(pixels.ink).toBeGreaterThan(0)
    expect(pixels.different).toBe(0)
    expect(gap_ms).toBeLessThanOrEqual(limits.freeze_ms)
  })
}
