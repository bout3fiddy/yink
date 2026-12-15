// bun run build && BOARD_LATENCY=1 bunx playwright test tests/paired_open.e2e.ts
// A phone away from home, paired through the handshake stand-in, opens a board shaped like the
// person's large ones (fixtures/real_board.ts) over its own WebRTC line. The board gzips what it
// sends a page that asks (src/shared/sync_gzip_bounds.ts). One check runs with every journey:
// the board's opening crosses the line gzipped, within a budget. The timings run on demand, on
// an open line and on a weak cellular one (tests/board_latency.md, "Paired opens away").
import { expect, test, type Browser, type Page } from './journey'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { child_stop } from './board_child'
import { canvas_editor } from './canvas_editor'
import { phone_line, type PhoneLine } from './fixtures/phone_line'
import { landing_probe, sync_probe, visit_probe } from './fixtures/latency_probe'
import { profiled } from './fixtures/latency_profile'
import { watch_edits, loaded_edit, cpu_ms } from './fixtures/rtc_load'
import { pen_take } from './whiteboard_board'
import { strip_open } from './top_strip'

const line_cellular = { latency_ms: 35, up_ms: 35, bytes_sec: 500_000 }
const benchmark = process.env.BOARD_LATENCY === '1'
// The loopback handshake uses a test certificate, including for its worker.
test.use({ trace: 'off', launchOptions: { args: ['--ignore-certificate-errors'] } })

type Board = { id: string; name: string; pages: number; bytes: number }
type Host = {
  pid: number
  picture?: { hash: string; bytes: number; path: string }
  boards: Board[]
  local: string
  handshake: string
  code: string
}

// The large board is 1.3 MB as the board sends it, and 0.18 MB gzipped. Everything that comes
// down the line while the phone opens it must stay under this: ungzipped, it cannot.
const real_open_bytes_max = 400_000

async function with_host(
  run: (host: Host) => Promise<void>, adapter = process.env.BOARD_RTC ?? 'werift',
) {
  const root = mkdtempSync(join(tmpdir(), 'paired-open-'))
  const child = spawn('bun', ['tests/fixtures/paired_open_host.ts', join(root, 'boards')], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, BOARD_RTC: adapter },
  })
  try {
    const line = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next()
    if (line.done) throw new Error('The board exited before it listened')
    await run(JSON.parse(line.value) as Host)
  } finally {
    await child_stop(child)
    rmSync(root, { recursive: true, force: true })
  }
}

const board_named = (host: Host, name: string) => host.boards.find((one) => one.name === name)!

// Shape 0 of the newest page, which a device opens first.
const target = (board: Board) =>
  `[data-shape-id="shape:scene-${board.name}-${board.pages - 1}-0"] .tl-rich-text`

// An old Mac advertises its second channel without the combined opening.
function older_mac() {
  const browser: Window = window
  const request = browser.fetch.bind(browser)
  browser.fetch = async (input, init) => {
    const response = await request(input, init)
    if (!response.ok || new URL(response.url).pathname !== '/api/direct') return response
    const { join, ...body } = await response.json()
    if (join === 1) document.documentElement.dataset.legacy = 'yes'
    return Response.json(body)
  }
}

// A phone-sized page paired through the handshake stand-in, its line to the board open.
async function phone_paired(
  browser: Browser, host: Host, line: PhoneLine | null, legacy = false,
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    ignoreHTTPSErrors: true,
  })
  const page = await context.newPage()
  if (legacy) await page.addInitScript(older_mac)
  await page.addInitScript(landing_probe)
  if (line !== null) await page.addInitScript(phone_line, line)
  await page.goto(host.handshake + '/draw?device=' + host.code)
  await page.waitForFunction(() => window.boardLatency.shell_ms !== undefined, undefined, {
    timeout: 30_000,
  })
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open')
  await page.evaluate(sync_probe)
  return page
}

// From the tap on the board's link to its newest page drawn: timings and bytes down the line.
async function board_open(page: Page, board: Board) {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await page.evaluate(visit_probe, { shape: target(board), stage: false, session: board.id })
  await page.locator(`.rail__link[href="/s/${board.id}/draw"]`).tap()
  await page.waitForFunction(() => window.boardLatency.visit?.done, undefined, { timeout: 60_000 })
  const visit = await page.evaluate(() => window.boardLatency.visit!)
  expect(visit.connections).toBeGreaterThan(0)
  // Stop the clock at first paint, but never count a fast partial opening as a success.
  await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
  const { ready_ms, sync_ms, message_ms, live_bytes, board_bytes, before_gap_ms } = visit
  return {
    ready_ms, sync_ms, message_ms, live_bytes, board_bytes, before_gap_ms,
    opened_ms: visit.opened_ms,
    connections: visit.connections,
    after_gap_ms: visit.after_gap_ms,
  }
}

async function picture_add(page: Page, id: string) {
  return page.evaluate(async (session) => {
    const surface = document.createElement('canvas')
    surface.width = surface.height = 32
    surface.getContext('2d')!.fillRect(0, 0, 32, 32)
    const png = surface.toDataURL('image/png').split(',')[1]!
    const reply = await fetch('/api/picture?session=' + session, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ png }),
    })
    if (!reply.ok) throw Error('Fixture picture rejected: ' + reply.status)
    return (await reply.json()).asset_id as string
  }, id)
}

async function page_contents(page: Page) {
  return (await canvas_editor(page)).evaluate((editor) =>
    editor.getPages().map(({ id }) => [...editor.getPageShapeIds(id)].sort()),
  )
}

// A first canvas read on WebKit can take a second, even for one pixel.
async function pattern_reads(page: Page) {
  return page.evaluateHandle(() => {
    const original = HTMLCanvasElement.prototype.toDataURL
    let reads = 0
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      if (this.width === 1 && this.height === 1) reads++
      return original.apply(this, args)
    }
    return () => {
      HTMLCanvasElement.prototype.toDataURL = original
      return reads
    }
  })
}

test('a paired phone is sent a large board gzipped', async ({ browser }) => {
  await with_host(async (host) => {
    const page = await phone_paired(browser, host, null)
    try {
      const real = board_named(host, 'real')
      const reads = await pattern_reads(page)
      const opened = await board_open(page, real)
      console.log('Opening phases', JSON.stringify(opened))
      expect(await reads.evaluate((stop) => stop())).toBe(0)
      await expect(page.getByTestId('ready-pattern-fill-defs')).toHaveCount(0)
      expect(opened.live_bytes).toBeGreaterThan(0)
      expect(opened.live_bytes).toBeLessThan(real_open_bytes_max)
      expect(real.bytes).toBeGreaterThan(3 * real_open_bytes_max)
      const records = await page_contents(page)
      expect(records).toHaveLength(real.pages)
      await board_open(page, board_named(host, 'small'))
      const back = await board_open(page, real)
      expect(back.connections).toBe(1)
      expect(back.live_bytes).toBeGreaterThan(0)
      expect(back.live_bytes).toBeLessThan(4096)
      expect(await page_contents(page)).toEqual(records)
    } finally {
      await page.context().close()
    }
  })
})

const profiles: [string, PhoneLine | null][] = process.env.BOARD_LINE_SWEEP === '1' ? [
  ['4mbps-70ms', line_cellular],
  ['4mbps-0ms', { ...line_cellular, latency_ms: 0, up_ms: 0 }],
  ['400mbps-0ms', { latency_ms: 0, up_ms: 0, bytes_sec: 50_000_000 }],
  ['400mbps-70ms', { ...line_cellular, bytes_sec: 50_000_000 }],
] : [
  ['an open line', null],
  ['a cellular line', line_cellular],
]

for (const [name, line] of profiles) {
  test('a paired phone opens a large board on ' + name, async ({ browser }) => {
    test.skip(!benchmark, 'Run the latency benchmark on demand')
    await with_host(async (host) => {
      const page = await phone_paired(browser, host, line)
      try {
        for (const pass of ['first', 'return']) {
          const sample = await profiled(page, 'away-' + pass, () =>
            board_open(page, board_named(host, 'real')),
          )
          const peer = process.env.BOARD_RTC
          const adapter = peer?.startsWith('rust') ? peer : undefined
          console.log('real', name, pass, JSON.stringify({ ...sample, adapter }))
          await board_open(page, board_named(host, 'small'))
        }
      } finally {
        await page.context().close()
      }
    })
  })
}

if (benchmark) {
  for (const legacy of [false, true]) {
    const purpose = legacy ? 'an older Mac' : 'a different drawing'
    test('a paired return requires a fresh opening for ' + purpose, async ({ browser }) => {
      await with_host(async (host) => {
        const page = await phone_paired(browser, host, null, legacy)
        try {
          const real = board_named(host, 'real')
          await board_open(page, real)
          await board_open(page, board_named(host, 'small'))
          const asset = legacy ? null : await picture_add(page, real.id)
          const back = await board_open(page, real)
          expect(back.live_bytes).toBeGreaterThan(100_000)
          expect(back.connections).toBe(1)
          if (legacy) await expect(page.locator('html')).toHaveAttribute('data-legacy', 'yes')
          else {
            const editor = await canvas_editor(page)
            const assets = await editor.evaluate((e) => e.getAssets().map((a) => a.id))
            expect(assets).toContain(asset)
          }
        } finally {
          await page.context().close()
        }
      })
    })
  }

  test('pattern fills on demand after a plain opening', async ({ browser }) => {
    await with_host(async (host) => {
      const page = await phone_paired(browser, host, null)
      try {
        await board_open(page, board_named(host, 'small'))
        await expect(page.getByTestId('ready-pattern-fill-defs')).toHaveCount(0)
        const editor = await canvas_editor(page)
        await editor.evaluate((editor) => {
          const center = editor.getViewportPageBounds().center
          editor.createShape({
            type: 'geo', x: center.x - 50, y: center.y - 50,
            props: { w: 100, h: 100, fill: 'pattern' },
          })
        })
        const defs = page.getByTestId('ready-pattern-fill-defs')
        await expect(defs).toHaveCount(1)
        const count = await defs.locator('pattern image').count()
        expect(count).toBeGreaterThanOrEqual(2)
        const shape = page.locator('.tl-shape path[fill^="url(#"]').last()
        await expect(shape).toBeInViewport()
        const used = await shape.evaluate((path) => {
          const key = path.getAttribute('fill')!.slice(5, -1)
          return !!document.getElementById(key)?.querySelector('image[href^="blob:"]')
        })
        expect(used).toBe(true)
        await page.screenshot({ path: test.info().outputPath('pattern.png') })
        console.log('paired', JSON.stringify({ pattern_tiles: count }))
      } finally {
        await page.context().close()
      }
    })
  })
}

if (process.env.BOARD_RTC_LOAD === '1') {
  test('a phone draws while downloading a full picture', async ({ browser }, info) => {
    const which = process.env.BOARD_RTC ?? 'werift'
    const sides = which === 'all' ? ['werift', 'rust-parts', 'rust'] :
      which === 'both' ? ['werift', 'rust'] : [which]
    // Rotate the first peer. Six repeats give every order of three peers.
    const first = info.repeatEachIndex % sides.length
    sides.push(...sides.splice(0, first))
    if (Math.floor(info.repeatEachIndex / sides.length) % 2) sides.reverse()
    for (const adapter of sides) await loaded_batch(browser, adapter)
  })
}

async function loaded_batch(browser: Browser, adapter: string) {
  await with_host(async (host) => {
    const page = await phone_paired(browser, host, null)
    try {
      await page.evaluate(watch_edits)
      await board_open(page, board_named(host, 'small'))
      await pen_take(page)
      if (!host.picture) throw new Error('No test image')
      const start = cpu_ms(host.pid, adapter)
      const rows = []
      for (let i = 0; i < 5; i++) rows.push(await loaded_edit(page, host.picture, i))
      const cpu = cpu_ms(host.pid, adapter) - start
      expect(await page.evaluate(() => window.transportTrial.connections)).toBe(1)
      expect(await page.evaluate(() => window.transportTrial.edits.length)).toBe(5)
      await expect(page.locator('.surface .tl-shape[data-shape-type="draw"]')).toHaveCount(5)
      expect(cpu).toBeGreaterThanOrEqual(0)
      for (const { transfer_ms, ack_ms, ink_ms } of rows) {
        const goodput_mbps = 8 * host.picture.bytes / transfer_ms / 1000
        const sample = { adapter, transfer_ms, ack_ms, ink_ms, goodput_mbps }
        console.log('paired', JSON.stringify(sample))
      }
      console.log('paired', JSON.stringify({ adapter, cpu_ms: cpu, bytes: host.picture.bytes }))
    } finally {
      await page.context().close()
    }
  }, adapter)
}
