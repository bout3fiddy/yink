import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { docs_build } from '../src/docs/build'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
const site = fileURLToPath(new URL('../site/', import.meta.url))

async function serve(root = site): Promise<{ origin: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.json': 'application/json',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
  }
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://host').pathname)
    const file = path.join(root, path.normalize(pathname === '/' ? '/index.html' : pathname))

    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end()
      return
    }

    const type = types[path.extname(file)] ?? 'application/octet-stream'
    response.writeHead(200, { 'content-type': type }).end(fs.readFileSync(file))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()

  if (typeof address !== 'object' || address === null) throw new Error('the server has a port')

  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done())
        server.closeAllConnections()
      }),
  }
}

async function visit(page: Page, origin: string, errors: string[]) {
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort())
  await page.goto(`${origin}/`)
  await expect(page.locator('#hello-title')).toBeVisible()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.in-a')].every((element) => element.getAnimations().length === 0),
  )
}

for (const [name, width, height] of [
  ['a phone', 390, 844],
  ['the iPad', 1180, 820],
] as const) {
  test.describe(`on ${name}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true })

    test('the page keeps to the screen, the doodle clear of its title, and goes from the film to the way in', async ({
      page,
    }) => {
      const server = await serve()
      const errors: string[] = []

      try {
        await visit(page, server.origin, errors)
        await expect(page).toHaveTitle('Yink')
        await expect(page.locator('.brand')).toHaveText('Yink')
        await expect(page.locator('.command')).toHaveAttribute(
          'data-copy', 'curl -fsSL https://yink.app/install | sh',
        )
        await expect(page.getByRole('link', { name: 'Get it on GitHub' })).toHaveAttribute(
          'href', 'https://github.com/bout3fiddy/yink',
        )
        const clear = await page.evaluate(() => {
          const cast = document.querySelector('#cast')!.getBoundingClientRect()
          return ['.hello__title', '.ring', '.hello__lede'].filter((selector) => {
            const r = document.querySelector(selector)!.getBoundingClientRect()
            return r.left < cast.right && cast.left < r.right && r.top < cast.bottom && cast.top < r.bottom
          })
        })
        expect(clear).toEqual([])

        await page.locator('#bye-title').scrollIntoViewIfNeeded()
        await expect(page.locator('#bye-title')).toHaveText('Start doodle-building.')
        const wide = await page.evaluate(() => ({
          page: document.documentElement.scrollWidth,
          view: innerWidth,
          title: Math.ceil(document.querySelector('#bye-title')!.getBoundingClientRect().right),
        }))
        expect(wide.page).toBe(wide.view)
        expect(wide.title).toBeLessThanOrEqual(wide.view)

        const parts = await page.locator('main > section').evaluateAll((all) => all.map((one) => one.className))
        expect(parts).toEqual(['hello wrap', 'bye wrap', 'hi wrap'])
        const x = 'https://x.com/fiddyresearch'
        await expect(page.getByRole('link', { name: 'Say hi on X' })).toHaveAttribute('href', x)
        await expect(page.getByRole('link', { name: 'Say hi to @fiddyresearch on X' })).toHaveAttribute('href', x)
        await expect(page.getByRole('link', { name: '@fiddyresearch on X', exact: true })).toHaveAttribute('href', x)
        await expect(page.getByRole('link', { name: 'nanda.swadhin@gmail.com', exact: true })).toHaveAttribute(
          'href', /^mailto:nanda\.swadhin@gmail\.com\?/,
        )
        for (const selector of ['.hi__handle', '.hi__mail']) {
          const hello = await page.locator(selector).evaluate((handle) => {
            const parts = [handle, ...handle.querySelectorAll('svg, span:not(:empty)')].map((one) =>
              one.getBoundingClientRect(),
            )
            return { left: Math.min(...parts.map((box) => box.left)), right: Math.max(...parts.map((box) => box.right)) }
          })
          expect(hello.left).toBeGreaterThanOrEqual(0)
          expect(hello.right).toBeLessThanOrEqual(wide.view)
        }

        await page.evaluate(() => scrollTo(0, 0))
        const cat = page.getByRole('button', { name: 'Poke the cat' })
        await cat.focus()
        await page.keyboard.press('Enter')
        await expect(cat).toHaveClass(/\bpoke\b/)

        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })
}

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true })

  test('the title and its ring keep to the screen', async ({ page }) => {
    const server = await serve()
    const errors: string[] = []

    try {
      await visit(page, server.origin, errors)
      const fit = () =>
        page.evaluate(() => {
          const boxes = [...document.querySelectorAll('.hello__title > .word, .ring')].map((element) =>
            element.getBoundingClientRect(),
          )
          return {
            page: document.documentElement.scrollWidth,
            view: innerWidth,
            left: Math.floor(Math.min(...boxes.map((box) => box.left))),
            right: Math.ceil(Math.max(...boxes.map((box) => box.right))),
          }
        })
      const small = await fit()
      expect(small.page).toBe(small.view)
      expect(small.left).toBeGreaterThanOrEqual(0)
      expect(small.right).toBeLessThanOrEqual(small.view)

      const nav = await page.locator('.nav').evaluate((pill) => {
        const box = pill.getBoundingClientRect()
        const inside = [...pill.querySelectorAll('a')].filter((link) => link.offsetParent !== null)
        return { left: box.left, right: box.right, overflows: inside.some((link) => link.getBoundingClientRect().right > box.right) }
      })
      expect(nav.left).toBeGreaterThanOrEqual(12)
      expect(nav.right).toBeLessThanOrEqual(small.view - 12)
      expect(nav.overflows).toBe(false)

      const mail = await page.locator('.hi__mail').evaluate((link) => {
        const parts = [link, ...link.querySelectorAll('svg')].map((one) => one.getBoundingClientRect())
        return { left: Math.min(...parts.map((box) => box.left)), right: Math.max(...parts.map((box) => box.right)) }
      })
      expect(mail.left).toBeGreaterThanOrEqual(0)
      expect(mail.right).toBeLessThanOrEqual(small.view)

      await page.setViewportSize({ width: 700, height: 360 })
      const turned = await fit()
      expect(turned.page).toBe(turned.view)
      expect(turned.right).toBeLessThanOrEqual(turned.view)
      const buttons = await page.locator('.actions .button').evaluateAll((all) =>
        all.map((one) => one.getBoundingClientRect()).map((box) => [box.top, box.right]),
      )
      expect(buttons).toHaveLength(2)
      expect(buttons[1]![0]).toBeGreaterThan(buttons[0]![0])
      expect(Math.max(buttons[0]![1], buttons[1]![1])).toBeLessThanOrEqual(turned.view)
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })
})

test.describe('on the iPad, the film', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true })

  test('plays whole on a press, and gives the board back to its loop at the end', async ({ page }) => {
    const server = await serve()
    const errors: string[] = []

    try {
      await visit(page, server.origin, errors)
      const state = () =>
        page.evaluate(() => {
          const loop = document.querySelector<HTMLVideoElement>('.easel__loop')!
          const film = document.querySelector<HTMLVideoElement>('.easel__film')!
          return {
            loop: { muted: loop.muted, controls: loop.controls, shown: loop.checkVisibility() },
            film: { muted: film.muted, controls: film.controls, shown: film.checkVisibility() },
            play: document.querySelector('.easel__play')!.checkVisibility(),
          }
        })
      expect(await state()).toEqual({
        loop: { muted: true, controls: false, shown: true },
        film: { muted: false, controls: true, shown: false },
        play: true,
      })

      await page.getByRole('button', { name: 'Play the film, with sound' }).tap()
      expect(await state()).toEqual({
        loop: { muted: true, controls: false, shown: false },
        film: { muted: false, controls: true, shown: true },
        play: false,
      })

      await page.locator('.easel__film').dispatchEvent('ended')
      expect((await state()).play).toBe(true)
      expect((await state()).film.shown).toBe(false)
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })
})

test('every picture and recording the page names, and its link preview, is in site/', async ({ page }) => {
  const server = await serve()
  const errors: string[] = []

  try {
    await visit(page, server.origin, errors)
    const named = await page.evaluate(() => {
      const found = new Set<string>()
      document.querySelectorAll('[src], [poster], link[href], use[href]').forEach((element) => {
        for (const name of ['src', 'poster', 'href']) {
          const value = element.getAttribute(name)
          if (value && !value.startsWith('#')) found.add(new URL(value, location.href).href)
        }
      })
      const preview = document.querySelector('meta[property="og:image"]')?.getAttribute('content')
      if (preview) found.add(new URL(new URL(preview).pathname, location.href).href)
      return [...found].filter((url) => url.startsWith(location.origin))
    })
    expect(named.length).toBeGreaterThan(5)

    const missing: string[] = []
    for (const url of named) {
      const response = await page.request.get(url)
      if (!response.ok()) missing.push(url)
    }
    expect(missing).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await server.close()
  }
})

test.describe('on the iPad, the cast', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true })

  test('answers a first tap with its voice, and no box where the tap lands', async ({ page }) => {
    const server = await serve()
    const errors: string[] = []

    try {
      await page.addInitScript(() => {
        const Real = window.AudioContext
        const started: number[] = []
        ;(window as unknown as { started: number[] }).started = started
        window.AudioContext = class extends Real {
          constructor() {
            super()
            void super.suspend()
          }
          resume() {
            return new Promise<void>((done) => setTimeout(() => void super.resume().then(done), 80))
          }
          createOscillator() {
            started.push(performance.now())
            return super.createOscillator()
          }
        } as typeof AudioContext
      })
      await visit(page, server.origin, errors)
      const cat = page.getByRole('button', { name: 'Poke the cat' })
      expect(await cat.evaluate((element) => getComputedStyle(element).webkitTapHighlightColor)).toBe('rgba(0, 0, 0, 0)')
      await cat.tap()
      await page.waitForFunction(() => (window as unknown as { started: number[] }).started.length > 0)
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })
})

test.describe('the docs', () => {
  let built = ''
  test.beforeAll(() => {
    built = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-'))
    fs.cpSync(site, built, { recursive: true })
    docs_build(built)
  })
  test.afterAll(() => {
    if (built !== '') fs.rmSync(built, { recursive: true, force: true })
    built = ''
  })

  function index_reads(page: Page) {
    let count = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/docs/search.json') count++
    })
    return () => count
  }

  async function open(page: Page, slug: string, errors: string[]) {
    const server = await serve(built)
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort())
    await page.goto(`${server.origin}/docs/${slug}.html`)
    return server
  }

  test.describe('on a computer', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('a paused documentation film stays paused after scrolling back', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.addInitScript(() => {
        const video = HTMLVideoElement.prototype
        Object.defineProperty(video, 'paused', {
          get() { return this.dataset.requested !== 'playing' },
        })
        video.play = async function () { this.dataset.requested = 'playing' }
        video.pause = function () { this.dataset.requested = 'paused' }
      })
      const errors: string[] = []
      const server = await open(page, 'interactive', errors)
      const films = page.locator('.shot video')
      const first = films.first()
      try {
        await first.scrollIntoViewIfNeeded()
        await expect(first).toHaveAttribute('data-requested', 'playing')
        await first.click()
        await expect(first).toHaveAttribute('data-requested', 'paused')
        await films.last().scrollIntoViewIfNeeded()
        await expect(films.last()).toHaveAttribute('data-requested', 'playing')
        await expect(first).not.toBeInViewport()
        await first.scrollIntoViewIfNeeded()
        await expect(films.last()).toHaveAttribute('data-requested', 'paused')
        await expect(first).toHaveAttribute('data-requested', 'paused')
        await first.click()
        await expect(first).toHaveAttribute('data-requested', 'playing')
        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })

    test('a search finds a page by its words and goes to it', async ({ page }) => {
      const errors: string[] = []
      const reads = index_reads(page)
      const server = await open(page, 'installation', errors)

      try {
        await page.keyboard.press('/')
        const search = page.getByRole('dialog', { name: 'Search the documentation' })
        await expect(search).toBeVisible()
        await page.keyboard.type('pair')
        const found = search.locator('a b')
        await expect(found.first()).toHaveText('pair')
        await expect(found.nth(1)).toHaveText('Pair a device')

        await page.keyboard.press('Escape')
        await expect(search).toBeHidden()

        await page.keyboard.press('/')
        await page.keyboard.type('environment variables')
        await expect(found.first()).toHaveText('Environment variables')
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(/installation\.html#variables$/)
        expect(reads()).toBe(1)
        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('the pages are a drawer the height of the screen, and a page closes it', async ({ page }) => {
      const errors: string[] = []
      const reads = index_reads(page)
      const server = await open(page, 'installation', errors)

      try {
        await page.getByRole('button', { name: 'Pages' }).tap()
        const pages = page.getByRole('navigation', { name: 'Pages' })
        await expect(pages).toBeInViewport()
        await page.waitForFunction(() => {
          const side = document.querySelector('.side')!.getBoundingClientRect()
          return side.left === 0 && side.bottom === innerHeight
        })
        await pages.getByRole('link', { name: 'Pair a device' }).tap()
        await expect(page).toHaveURL(/pairing\.html$/)
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pair a device')
        await expect(pages).not.toBeInViewport()
        expect(reads()).toBe(0)
        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })
})
