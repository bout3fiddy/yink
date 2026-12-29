import { canvas_editor } from './canvas_editor'
import { expect, test, type Page } from './journey'
import { layout_faults, settled } from './layout_faults'
import { first_visit, paired, weather } from './paired_host'

const it = test.extend(paired)

it('Home opens whole with no network, before the app runs, and a board opens from it', async ({ run }) => {
  await first_visit(run)
  const { host, context } = run
  await run.tell('away')
  const page = await context.newPage()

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
  await page.goto(`${host.handshake}/?device=${host.code}`)
  expect(await page.evaluate(() => (window as { first_shown?: string }).first_shown)).toBeTruthy()
  await expect(page.locator('html')).toHaveAttribute('data-home-kept', '')
  await expect(weather(page)).toBeVisible()

  await page.getByRole('button', { name: /^Boards/ }).tap()
  await expect(page.locator('.rail__link').first()).toBeVisible()

  await run.tell('back')
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
  await page.locator('.rail__link').first().tap()
  await expect(page.locator('.tl-canvas')).toBeVisible()
  await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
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

const unsent = () => {
  const { tlsync } = window as unknown as { tlsync: { speculativeChanges: { added: object } } }
  return Object.keys(tlsync.speculativeChanges.added).length
}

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

  await run.tell('newer')
  const editor = await canvas_editor(page)
  const stroke = (id: string) =>
    editor.evaluate(async (each, name) => {
      each.createShape({ id: `shape:${name}` as never, type: 'geo', x: 40, y: 200 })
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    }, id)
  await stroke('sent')
  await expect.poll(() => page.evaluate(unsent)).toBe(0)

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

it('Reload Yink in Settings loads the newest page, and any page when there is none newer', async ({
  run,
}) => {
  await first_visit(run)
  const { host, context } = run
  const page = await context.newPage()
  await page.goto(`${host.handshake}/?at=settings`)
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open')
  const reload = page.getByRole('button', { name: /^Reload Yink/ })
  await reload.scrollIntoViewIfNeeded()
  await settled(page)
  expect(await layout_faults(page)).toEqual([])
  await page.screenshot({ path: test.info().outputPath('reload-row.png') })
  await mark(page)
  await reload.tap()
  await expect.poll(() => marked(page).catch(() => true)).toBe(false)
  await expect(page.locator('meta[name="newer"]')).toHaveCount(0)

  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open')
  await reload.scrollIntoViewIfNeeded()
  await mark(page)
  await run.tell('newer')
  await reload.tap()
  await expect(page.locator('meta[name="newer"]')).toHaveCount(1)
  expect(await marked(page)).toBe(false)
  await expect(reload).toBeVisible()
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
