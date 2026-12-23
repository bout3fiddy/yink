// bun run build && bunx playwright test tests/home_open.e2e.ts
// The app opened again, as from its icon: Home is on the screen from the device itself, before
// the app's script runs and with no network at all. A newer build takes its place, and a device
// the computer turns away is emptied. The rules are formal/KeptPage.tla's.
import { canvas_editor } from './canvas_editor'
import { expect, test, type Page } from './journey'
import { first_visit, paired, weather } from './paired_host'

const it = test.extend(paired)

it('Home opens whole with no network, before the app runs, and a board opens from it', async ({ run }) => {
  await first_visit(run)
  const { host, context } = run
  await run.tell('away')
  const page = await context.newPage()

  // What the page shows as its own first script begins, with the app still to be fetched.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const shown = document.querySelector('.lines__weather')?.textContent ?? null
      Object.assign(window, { first_shown: shown })
    })
    new MutationObserver(() => {
      if (document.querySelector('main.home') === null) return
      const had = (window as { home_gone?: boolean }).home_gone
      if (had === undefined) Object.assign(window, { home_gone: false })
    }).observe(document, { childList: true, subtree: true })
  })
  // As the icon opens it: by the address it was saved from, its code with it.
  await page.goto(`${host.handshake}/?device=${host.code}`)
  expect(await page.evaluate(() => (window as { first_shown?: string }).first_shown)).toBeTruthy()
  await expect(page.locator('html')).toHaveAttribute('data-home-kept', '')
  await expect(weather(page)).toBeVisible()

  // The app itself takes over from the picture, still with no network.
  // A press on the picture itself, at the first moment there is one, is the app's to answer.
  await page.getByRole('button', { name: /^Boards/ }).tap()
  await expect(page.locator('.rail__link').first()).toBeVisible()

  await run.tell('back')
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
  await page.locator('.rail__link').first().tap()
  await expect(page.locator('.tl-canvas')).toBeVisible()
  await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
  // The canvas's rules come before the app's own, as they were written to.
  const first = await page.evaluate(() => {
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    return links.map((link) => link.href.includes('/tldraw-'))
  })
  expect(first[0]).toBe(true)
  expect(first.slice(1)).not.toContain(true)
})

it('a board the device has not heard of is looked for, not called missing', async ({ run }) => {
  await first_visit(run)
  const { host, context } = run
  const page = await context.newPage()
  await page.goto(`${host.handshake}/`)
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('yink.kept.sessions')!)
    for (const list of [kept, ...kept.projects]) {
      for (const name of ['boards', 'arranged']) if (name in list) list[name] = []
    }
    kept.sessions = []
    localStorage.setItem('yink.kept.sessions', JSON.stringify(kept))
  })
  await page.addInitScript(() => {
    const missing = () => {
      if (document.body?.textContent?.includes('There is no such board')) {
        Object.assign(window, { called_missing: true })
      }
    }
    new MutationObserver(missing).observe(document, { childList: true, subtree: true })
  })
  await page.goto(`${host.handshake}/s/${host.boards[0]!.id}`)
  await expect(page.locator('.tl-canvas')).toBeVisible()
  expect(await page.evaluate(() => 'called_missing' in window)).toBe(false)
})

// The kept page as an older build's would be.
const older = (page: Page) =>
  page.evaluate(async () => {
    const cache = await caches.open('yink-app-1')
    const html = await (await cache.match('/kept/page'))!.text()
    const named = html.replace(' /assets/draw_page', ' /assets/older.js /assets/draw_page')
    const old = named.replace('<title>', '<meta name="older" content="yes"><title>')
    const headers = { 'content-type': 'text/html; charset=utf-8' }
    await cache.put('/kept/page', new Response(old, { headers }))
  })

it('a newer build takes the place of the kept one', async ({ run }) => {
  await first_visit(run)
  const { host, context } = run
  const page = await context.newPage()
  await page.goto(`${host.handshake}/`)
  await older(page)
  await page.goto(`${host.handshake}/`)
  await expect(page.locator('meta[name="older"]')).toHaveCount(0)
  await expect(weather(page)).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
})

// Put away for a minute and come back to, as the browser tells the page of it.
const come_back = (page: Page) =>
  page.evaluate(() => {
    const seen = (now: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: now })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    seen('hidden')
    const clock = Date.now
    Date.now = () => clock() + 60_000
    seen('visible')
  })

// The strokes the computer has not answered for.
const unsent = () => {
  const { tlsync } = window as unknown as { tlsync: { speculativeChanges: { added: object } } }
  return Object.keys(tlsync.speculativeChanges.added).length
}

// Loaded anew, a page has lost this mark.
const marked = (page: Page) => page.evaluate(() => 'same_page' in window)
const mark = (page: Page) => page.evaluate(() => void Object.assign(window, { same_page: true }))

it('a page left open takes a newer build when come back to, and loses no stroke to it', async ({
  run,
}) => {
  await first_visit(run)
  const { host, context } = run
  const page = await context.newPage()
  await page.goto(`${host.handshake}/s/${host.boards[0]!.id}`)
  await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open')
  await page.locator('.tl-canvas').tap({ position: { x: 200, y: 500 } })
  await mark(page)

  // The computer is started again as a newer build. The page in hand stays as it is.
  await run.tell('newer')
  const editor = await canvas_editor(page)
  const stroke = (id: string) =>
    editor.evaluate(async (each, name) => {
      each.createShape({ id: `shape:${name}` as never, type: 'geo', x: 40, y: 200 })
      // The sync library is told of it on the next frame.
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    }, id)
  await stroke('sent')
  await expect.poll(() => page.evaluate(unsent)).toBe(0)

  // One drawn with no way to the computer is only on this page: it is not taken away.
  // Coming back makes the connection again, so here its answer is not heard.
  await page.evaluate(() => {
    const { tlsync } = window as unknown as { tlsync: Record<string, unknown> }
    Object.assign(tlsync, { isConnectedToRoom: false, didReconnect: () => undefined })
  })
  await stroke('unsent')
  await expect.poll(() => page.evaluate(unsent)).toBe(1)
  await come_back(page)
  await expect
    .poll(() => page.evaluate(() => caches.match('/assets/newer.js').then((kept) => !!kept)))
    .toBe(true)
  await page.waitForTimeout(1500)
  expect(await marked(page)).toBe(true)

  // Sent once there is a way again, and only then is the page the newer one, strokes and all.
  await page.evaluate(() => {
    type Client = { didReconnect?: unknown; resetConnection(hard: boolean): void }
    const { tlsync } = window as unknown as { tlsync: Client }
    delete tlsync.didReconnect
    tlsync.resetConnection(true)
  })
  await expect(page.locator('meta[name="newer"]')).toHaveCount(1)
  await expect(page.locator('[data-shape-id="shape:sent"]')).toBeVisible()
  await expect(page.locator('[data-shape-id="shape:unsent"]')).toBeVisible()
  expect(await marked(page)).toBe(false)
})

it('a device turned away is emptied and shown how to pair', async ({ run }) => {
  await first_visit(run)
  await run.tell('unpair')
  const page = await run.context.newPage()
  await page.goto(`${run.host.handshake}/`)
  await expect(page.getByText('Pair this device first')).toBeVisible()
  const left = await page.evaluate(async () => ({
    kept: Object.keys(localStorage).filter((name) => name.startsWith('yink.kept.')),
    page: (await caches.match('/kept/page')) !== undefined,
  }))
  expect(left).toEqual({ kept: [], page: false })
})
