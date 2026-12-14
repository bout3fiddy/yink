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
import { landing_probe, sync_probe, visit_probe } from './fixtures/latency_probe'
import { phone_line } from './fixtures/phone_line'
import { archive_illustrate } from './fixtures/real_media'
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

async function visit(phone: Page, desktop: Page[], board: Board) {
  const id = `shape:scene-${board.name}-${board.pages - 1}-0`
  const shape = `.surface .tl-shape[data-shape-id="${id}"] .tl-rich-text`
  await strip_open(phone)
  await phone.getByRole('button', { name: 'Boards', exact: true }).tap()
  await phone.evaluate(visit_probe, { shape, stage: false, session: board.id })
  await phone.locator(`.rail__link[href="/s/${board.id}/draw"]`).tap()
  // Move on as soon as the drawing arrives. The previous board's watches would
  // otherwise finish before the next switch, hiding a leak.
  await Promise.all([
    phone.waitForFunction(
      () => window.boardLatency.visit?.ready_ms !== undefined, undefined, { timeout: 10_000 },
    ),
    ...desktop.map((page) => expect(page.locator(shape)).toBeInViewport()),
  ])
  const sample = await phone.evaluate(() => window.boardLatency.visit!)
  expect(sample.message_ms).toBeDefined()
  expect(sample.live_bytes).toBeGreaterThan(0)
  if (board.name === 'archive') {
    const bytes = sample.live_bytes + sample.board_bytes
    console.log('Illustrated board to first drawing frame', bytes, 'bytes in', sample.ready_ms, 'ms')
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
    const desktop = [stage, board]
    const boards = chromium ? ['small', 'dense', 'page', 'small', 'archive'] : ['small', 'archive']
    for (const name of boards) {
      await test.step('Follow ' + name, () =>
        visit(phone, desktop, host.boards.find((board) => board.name === name)!),
      )
    }
    await expect(phone.locator('.surface .tl-shape[data-shape-type="image"]')).toHaveCount(2)
    await expect(phone.locator('.surface .board-video__play')).toBeVisible()
    const work = await test.step('Open Pages and dismiss it', () => pages(phone))
    await pen_take(phone)
    if (chromium) await draw(phone)
    else {
      await phone.mouse.move(280, 290)
      await phone.mouse.down()
      await phone.mouse.move(340, 335, { steps: 6 })
      await phone.mouse.up()
    }
    await Promise.all([phone, ...desktop].map((screen) =>
      expect(screen.locator('.surface .tl-shape[data-shape-type="draw"]')).toBeInViewport(),
    ))
    // Let an export already running at dismissal finish and yield to the list.
    // Otherwise an export slower than the stroke can conceal an unwanted next one.
    await phone.waitForFunction(
      (work) => work.closed > 0 || !work.active, work, { timeout: 10_000 },
    )
    const closed = await work.evaluate((work) =>
      new Promise<number>((resolve) => requestAnimationFrame(() => resolve(work.closed))),
    )
    expect(closed, 'exports started after Pages closed').toBe(0)
  } finally {
    await phone.close()
  }
})
