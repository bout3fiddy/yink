import { expect, test, type Page } from './journey'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { steps, type Attempt } from '../src/shared/line_history'
import { contexts_close } from './board_child'

test.use({ launchOptions: { args: ['--ignore-certificate-errors'] } })

type Ready = { handshake: string; session: string; code: string; video_hash: string }
type Carried = { method: string; path: string }
type Handshake = {
  recovered: number
  opened: Attempt | null
  carried: Carried[]
  refused: Carried[]
  lines: number
  live: number
}

function computer() {
  const child = spawn('bun', ['tests/direct_board.ts'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const said = async () => {
    const line = await lines.next()
    if (line.done) throw new Error('The test computer stopped before it answered.')
    return JSON.parse(line.value) as unknown
  }
  const ask = async (word: 'handshake' | 'drop') => {
    child.stdin!.write(`${word}\n`)
    return (await said()) as Handshake
  }
  return { said, ask, child }
}

async function status_read(page: Page, session: string) {
  return page.evaluate(async (id) => {
    const answer = await fetch(`/api/status?session=${id}`, { cache: 'no-store' })
    return { status: answer.status, session: ((await answer.json()) as { session?: string }).session }
  }, session)
}

const meeting_paths = ['/api/direct', '/api/direct/more', '/api/devices/pair']

const board_paths = (handshake: Handshake) =>
  handshake.carried.filter(({ path }) => path.startsWith('/api/') || path === '/sync')

test('away, the page meets its computer and the handshake server carries nothing of the board', async ({
  browser,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  const board = computer()

  try {
    const { handshake, session, code, video_hash } = (await board.said()) as Ready
    const page = await context.newPage()
    const sockets: string[] = []
    page.on('websocket', (socket) => sockets.push(socket.url()))
    const root = page.locator('html')

    await page.goto(`${handshake}/s/${session}?device=${code}`)
    expect(new URL(page.url()).origin).toBe(handshake)

    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await expect(page.locator('.tl-canvas')).toBeVisible()

    await expect.poll(async () => (await board.ask('handshake')).lines).toBe(1)
    expect(sockets).toEqual([])
    await expect.poll(async () => (await board.ask('handshake')).live).toBeGreaterThanOrEqual(1)
    expect(await status_read(page, session)).toEqual({ status: 200, session })

    await expect.poll(async () => (await board.ask('handshake')).opened).not.toBeNull()
    const { opened } = await board.ask('handshake')
    const took = opened!.steps!
    expect(Object.keys(took).sort()).toEqual([...steps].sort())
    for (const order of [['offer', 'answer', 'taken'], ['path', 'secure', 'open', 'live']] as const) {
      const at = order.map((step) => took[step]!)
      expect(at).toEqual([...at].sort((a, b) => a - b))
    }
    expect(took.live!).toBeLessThanOrEqual(opened!.ms)
    expect(opened).toMatchObject({ came: 'load', way: expect.stringMatching(/^[hsp]{2}$/) })

    const written = await page.evaluate(async (id) => {
      const answer = await fetch(`/api/whiteboard/event/v2?session=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      return answer.status
    }, session)
    expect(written).not.toBe(403)
    expect(written).not.toBe(404)

    const shown = await page.evaluate(async (id) => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 48
      canvas.getContext('2d')!.fillRect(0, 0, 64, 48)
      const png = canvas.toDataURL('image/png').split(',')[1]!
      const put = await fetch(`/api/picture?session=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ png }),
      })
      const kept = (await put.json()) as { hash: string }
      const image = new Image()
      const loaded = new Promise<boolean>((done) => {
        image.onload = () => done(true)
        image.onerror = () => done(false)
      })
      image.src = `/api/picture?session=${id}&hash=${kept.hash}`
      document.body.append(image)
      const carried = navigator.serviceWorker.controller !== null
      return { put: put.status, loaded: await loaded, width: image.naturalWidth, carried }
    }, session)
    expect(shown).toEqual({ put: 200, loaded: true, width: 64, carried: true })

    await expect
      .poll(() =>
        page.evaluate(async () => {
          const kept = await (await caches.open('board-media-1')).keys()
          return kept.filter((request) => request.url.includes('/api/picture')).length
        }),
      )
      .toBe(1)

    const played = await page.evaluate(
      async ({ id, hash }) => {
        const video = document.createElement('video')
        video.preload = 'metadata'
        video.playsInline = true
        video.muted = true
        video.src = `/api/video?session=${id}&hash=${hash}#t=0.1`
        document.body.append(video)
        const ready = await new Promise<boolean>((done) => {
          const timer = setTimeout(() => done(false), 10_000)
          video.onloadeddata = () => {
            clearTimeout(timer)
            done(true)
          }
          video.onerror = () => {
            clearTimeout(timer)
            done(false)
          }
        })
        if (!ready) return { ready, w: 0, paused: true }
        video.currentTime = 0
        await video.play()
        return { ready, w: video.videoWidth, paused: video.paused }
      },
      { id: session, hash: video_hash },
    )
    expect(played).toEqual({ ready: true, w: 160, paused: false })

    const film = page.locator('.tl-shape[data-shape-type="video"]').first()
    await film.click({ button: 'right', force: true, timeout: 5000 })
    await expect(page.getByRole('dialog', { name: 'Download file' })).toBeVisible({ timeout: 3000 })
    const downloading = page.waitForEvent('download', { timeout: 10_000 })
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    const copy = readFileSync(await (await downloading).path())
    expect(createHash('sha256').update(copy).digest('hex')).toBe(video_hash)

    const first = await board.ask('handshake')
    expect(first.refused).toEqual([])
    expect(board_paths(first).map(({ path }) => path).sort()).toEqual(
      expect.arrayContaining(['/api/direct']),
    )
    expect(board_paths(first).filter(({ path }) => !meeting_paths.includes(path))).toEqual([])

    await board.ask('drop')
    await expect.poll(async () => (await board.ask('handshake')).lines, { timeout: 30_000 }).toBe(1)
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    expect(await status_read(page, session)).toEqual({ status: 200, session })

    const last = await board.ask('handshake')
    expect(last.refused).toEqual([])
    expect(sockets).toEqual([])
    expect(board_paths(last).filter(({ path }) => !meeting_paths.includes(path))).toEqual([])

    const others = [await context.newPage(), await context.newPage()]
    for (const other of others) {
      await other.goto(`${handshake}/s/${session}`)
      await expect(other.locator('html')).toHaveAttribute('data-board-line', 'open', {
        timeout: 30_000,
      })
    }
    await expect.poll(async () => (await board.ask('handshake')).lines).toBe(3)
    const meetings = (handshake: Handshake) => handshake.carried.filter(({ path }) => path === '/api/direct')
    const met = meetings(await board.ask('handshake')).length
    await page.waitForTimeout(6000)
    const later = await board.ask('handshake')
    expect(meetings(later).length).toBe(met)
    expect(later.lines).toBe(3)
    for (const each of [page, ...others]) {
      await expect(each.locator('html')).toHaveAttribute('data-board-line', 'open')
      expect(await status_read(each, session)).toEqual({ status: 200, session })
      await expect(each.locator('.tl-canvas')).toBeVisible()
    }
  } finally {
    await contexts_close([context], board.child)
  }
})

test('on a network that keeps the two apart, the page says why and the handshake server carries nothing', async ({
  browser,
}) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  const board = computer()

  try {
    const { handshake, session, code } = (await board.said()) as Ready
    const page = await context.newPage()
    const sockets: string[] = []
    page.on('websocket', (socket) => sockets.push(socket.url()))
    const root = page.locator('html')

    await page.addInitScript(() => {
      const Peer = window.RTCPeerConnection
      const shut = window as unknown as { network_shut: boolean }
      shut.network_shut = true
      window.RTCPeerConnection = class extends Peer {
        constructor(config?: RTCConfiguration) {
          super(shut.network_shut ? { ...config, iceTransportPolicy: 'relay' } : config)
        }
      }
    })
    await page.goto(`${handshake}/s/${session}?device=${code}`)

    await expect(root).toHaveAttribute('data-board-line', 'blocked', { timeout: 40_000 })
    await expect(root).toHaveAttribute('data-board-line-why', 'web_only')
    const notice = page.getByRole('status').filter({ hasText: 'cannot be reached from this network' })
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('It lets nothing through but web pages.')

    const failed = await page.evaluate(async (id) => {
      try {
        return (await fetch(`/api/status?session=${id}`, { cache: 'no-store' })).status
      } catch (error) {
        return (error as Error).name
      }
    }, session)
    expect(failed).toBe('TypeError')

    const picture = await page.evaluate(async (id) => {
      const began = performance.now()
      const image = new Image()
      const loaded = new Promise<boolean>((done) => {
        image.onload = () => done(true)
        image.onerror = () => done(false)
      })
      image.src = `/api/picture?session=${id}&hash=${'0'.repeat(64)}`
      const carried = navigator.serviceWorker.controller !== null
      return { loaded: await loaded, quick: performance.now() - began < 5000, carried }
    }, session)
    expect(picture).toEqual({ loaded: false, quick: true, carried: true })
    const shut = await board.ask('handshake')
    expect(shut.lines).toBe(0)
    expect(shut.refused).toEqual([])
    expect(sockets).toEqual([])
    expect(board_paths(shut).every(({ path }) => meeting_paths.includes(path))).toBe(true)

    const pending = () => page.evaluate(() => localStorage.getItem('yink.direct.failures'))
    expect(await pending()).toContain('web_only')
    expect(shut.recovered).toBe(0)

    const before = JSON.parse((await pending())!)[0]
    await page.reload()
    await expect(root).toHaveAttribute('data-board-line', 'blocked', { timeout: 40_000 })
    expect(JSON.parse((await pending())!)).toContainEqual(before)

    await page.evaluate(() => {
      ;(window as unknown as { network_shut: boolean }).network_shut = false
      window.dispatchEvent(new Event('online'))
    })
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await expect(notice).toHaveCount(0)
    await expect.poll(async () => (await board.ask('handshake')).lines).toBe(1)
    const met = await page.evaluate(async (id) => {
      return (await fetch(`/api/status?session=${id}`, { cache: 'no-store' })).status
    }, session)
    expect(met).toBe(200)
    await expect.poll(pending).toBeNull()
    const after = await board.ask('handshake')
    expect(after.recovered).toBe(1)
    expect(after.carried.some(({ path }) => path === '/api/telemetry')).toBe(false)
  } finally {
    await contexts_close([context], board.child)
  }
})

test('a page back before its network is has its line soon after, and says so meanwhile', async ({
  browser,
}) => {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 },
  })
  const board = computer()

  try {
    const { handshake, session, code } = (await board.said()) as Ready
    const page = await context.newPage()
    const root = page.locator('html')
    await page.addInitScript(() => {
      const Peer = window.RTCPeerConnection
      const shut = window as unknown as { network_shut: boolean }
      window.RTCPeerConnection = class extends Peer {
        constructor(config?: RTCConfiguration) {
          super(shut.network_shut ? { ...config, iceTransportPolicy: 'relay' } : config)
        }
      }
    })
    const shut_set = (value: boolean, tell: boolean) =>
      page.evaluate(([value, tell]) => {
        ;(window as unknown as { network_shut: boolean }).network_shut = value!
        if (tell) window.dispatchEvent(new Event('online'))
      }, [value, tell])
    await page.goto(`${handshake}/s/${session}?device=${code}`)
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await page.goto(`${handshake}/`)
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await expect(page.getByRole('main', { name: 'Home' })).toBeVisible()
    const notice = page.getByRole('status').filter({ hasText: 'Reconnecting' })
    await expect(notice).toHaveCount(0)

    for (const told of [false, true]) {
      await page.waitForTimeout(5500)
      await shut_set(true, false)
      await board.ask('drop')
      await expect(root).toHaveAttribute('data-board-line', 'meeting')
      if (!told) await expect(notice).toBeVisible({ timeout: 2400 })
      await shut_set(false, told)
      await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: told ? 2000 : 5000 })
      await expect(notice).toHaveCount(0)
      expect(await status_read(page, session)).toEqual({ status: 200, session })
    }
  } finally {
    await contexts_close([context], board.child)
  }
})
