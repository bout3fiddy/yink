// bun run build && bunx playwright test tests/home_open.e2e.ts
// The app opened again, as from its icon: Home is on the screen from the device itself, before
// the app's script runs and with no network at all. A newer build takes its place, and a device
// the computer turns away is emptied. The rules are formal/KeptPage.tla's.
import { expect, test, type BrowserContext, type Page } from './journey'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { child_stop } from './board_child'

test.use({ trace: 'off', viewport: { width: 390, height: 844 }, hasTouch: true })

type Host = { handshake: string; code: string; boards: { id: string; name: string }[] }
type Run = { host: Host; context: BrowserContext; tell: (word: 'unpair' | 'away' | 'back') => Promise<void> }

const trusted = { args: ['--ignore-certificate-errors'] }
// Home's two sentences on how things stand: there only once Home has its data.
const weather = (page: Page) => page.locator('.lines__weather')

const it = test.extend<{ run: Run }>({
  run: async ({ playwright, browserName }, use) => {
    const root = mkdtempSync(join(tmpdir(), 'home-open-'))
    const child = spawn('bun', ['tests/fixtures/paired_open_host.ts', join(root, 'boards')], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const said = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
    const options = browserName === 'chromium' ? trusted : {}
    const browser = await playwright[browserName].launch(options)
    try {
      const host = JSON.parse((await said.next()).value as string) as Host
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 }, hasTouch: true, ignoreHTTPSErrors: true,
      })
      context.setDefaultTimeout(20_000)
      const tell = async (word: string) => {
        child.stdin!.write(word + '\n')
        await said.next()
      }
      await use({ host, context, tell })
    } finally {
      await browser.close()
      await child_stop(child)
      rmSync(root, { recursive: true, force: true })
    }
  },
})

// The first visit: paired, Home up to date, and all of it kept.
async function first_visit({ host, context }: Run): Promise<void> {
  const page = await context.newPage()
  await page.goto(`${host.handshake}/draw?device=${host.code}`)
  await expect(weather(page)).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => caches.match('/kept/page').then((kept) => kept !== undefined)), {
      timeout: 40_000,
    })
    .toBe(true)
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('yink.kept.home') !== null))
    .toBe(true)
  await page.close()
}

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
  await page.goto(`${host.handshake}/draw?device=${host.code}`)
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
  await page.goto(`${host.handshake}/draw`)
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
  await page.goto(`${host.handshake}/s/${host.boards[0]!.id}/draw`)
  await expect(page.locator('.tl-canvas')).toBeVisible()
  expect(await page.evaluate(() => 'called_missing' in window)).toBe(false)
})

// The kept page as an older build's would be.
const older = (page: Page) =>
  page.evaluate(async () => {
    const cache = await caches.open('yink-app-1')
    const html = await (await cache.match('/kept/page'))!.text()
    const named = html.replace(' /assets/stage_page', ' /assets/older.js /assets/stage_page')
    const old = named.replace('<title>', '<meta name="older" content="yes"><title>')
    const headers = { 'content-type': 'text/html; charset=utf-8' }
    await cache.put('/kept/page', new Response(old, { headers }))
  })

it('a newer build takes the place of the kept one', async ({ run }) => {
  await first_visit(run)
  const { host, context } = run
  const page = await context.newPage()
  await page.goto(`${host.handshake}/draw`)
  await older(page)
  await page.goto(`${host.handshake}/draw`)
  await expect(page.locator('meta[name="older"]')).toHaveCount(0)
  await expect(weather(page)).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
})

it('a device turned away is emptied and shown how to pair', async ({ run }) => {
  await first_visit(run)
  await run.tell('unpair')
  const page = await run.context.newPage()
  await page.goto(`${run.host.handshake}/draw`)
  await expect(page.getByText('Pair this device first')).toBeVisible()
  const left = await page.evaluate(async () => ({
    kept: Object.keys(localStorage).filter((name) => name.startsWith('yink.kept.')),
    page: (await caches.match('/kept/page')) !== undefined,
  }))
  expect(left).toEqual({ kept: [], page: false })
})
