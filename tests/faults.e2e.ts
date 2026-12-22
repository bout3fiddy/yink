// One temporary host per worker. Only the phone's requests are intercepted. The server,
// the recorded voice and the two agents' separate inboxes are real.
import type { Ask } from '../src/shared/board_asks'
import { path_sync } from '../src/shared/constants'
import { held_answer_encode, held_pong, held_said_read } from '../src/shared/held'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { worker_daemons } from './board_child'
import { settled } from './layout_faults'
import {
  test as journey, expect, type Locator, type Page, type Request, type Route, type WebSocketRoute,
} from './journey'
import {
  action_ms,
  chat_button,
  chat_choose,
  chat_open,
  chat_send,
  command,
  field,
  mine,
  navigation_ms,
  protocol,
  send_button,
  soon,
  start_disposable,
} from './whiteboard_board'

type Host = {
  news: { asks: Ask[]; version: string }
  origin: string
  session: string
  cli: (...args: string[]) => ReturnType<typeof command>
  poll: (which?: 'Agent' | 'Second') => { id: string; text: string; request_id: string }[]
}

const older = 'Check the south pier'
const tapped = 'Check the north pier'
const newer = 'Check the harbour mouth'
const generation = 'n1-' + '7'.repeat(32)

// Keep a real answer in the sheet, including its link to the original agent.
async function answered(host: Omit<Host, 'news'>, binding: string) {
  const { origin, session, cli, poll } = host
  const headers = { 'content-type': 'application/json', 'x-board-generation': generation }
  const request_id = '018f1f2e-7b3c-7a11-8a22-0123456789a1'
  const body = JSON.stringify({ kind: 'sketch_notify', text: tapped, request_id, include_sketch: false })
  const sent = await fetch(origin + '/api/whiteboard/event/v2?session=' + session, {
    method: 'POST', headers, body, signal: AbortSignal.timeout(action_ms),
  })
  expect(sent.status).toBe(200)
  await sent.body?.cancel()
  const events = poll()
  expect(events.map((one) => one.request_id)).toEqual([request_id])
  const args = ['whiteboard-ack', '--binding', binding, '--event', events[0]!.id, '--state']
  expect(cli(...args, 'received').status).toBe('success')
  expect(cli(...args, 'updated', '--message', 'Done with ' + tapped).status).toBe('success')
}

const test = journey.extend<{}, { host: Host }>({
  host: [async ({}, use) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'yink-faults-')))
    const remaining = worker_daemons(root)
    const cli = (...args: string[]) => command(root, ...args)
    const opener = join(root, process.platform === 'darwin' ? 'open' : 'xdg-open')
    const binding = (name: string) => join(root, name + '.json')
    try {
      writeFileSync(opener, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
      writeFileSync(join(root, 'native.generation'), generation)
      await start_disposable(root)
      const args = ['--protocol', protocol, '--owner', 'faults', '--out', binding('Agent')]
      const link = cli('whiteboard-link', ...args)
      expect(link.status).toBe('success')
      const session = String(link.session)
      const origin = new URL(link.stage_url).origin
      const poll: Host['poll'] = (name = 'Agent') =>
        cli('whiteboard-poll', '--binding', binding(name), '--protocol', protocol).events
      const host = { origin, session, cli, poll }
      const second = ['--label', 'Second', '--out', binding('Second')]
      expect(cli('whiteboard-join', '--session', session, ...second).code).toBe('joined')
      await answered(host, binding('Agent'))
      // Keep the delayed response independent of other sends using this worker.
      const news = await (await fetch(origin + '/api/latest')).json()
      await use({ ...host, news })
    } finally {
      try {
        expect(cli('stop').status).toBe('success')
      } finally {
        rmSync(root, { recursive: true, force: true })
        expect(remaining(), 'Disposable boards still running after this worker').toEqual([])
      }
    }
  }, { scope: 'worker' }],
})

// A private binding never belongs in a trace. Chromium supplies the make-believe microphone.
test.use({
  viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  trace: 'off', permissions: ['microphone'], actionTimeout: action_ms, navigationTimeout: navigation_ms,
})

const line = (page: Page) => page.getByRole('button', { name: new RegExp('^' + tapped) })
const sheet = (page: Page) => page.getByRole('group', { name: tapped, exact: true })
const close = (page: Page) => sheet(page).getByRole('button', { name: 'Close', exact: true })

// An answer once opened folds into Home's line of those opened, which opens them again. The
// lines are pressed once they stand, not while they fold open.
async function opened_shown(page: Page) {
  const opened = page.getByRole('button', { name: /you have opened/ })
  await expect(opened).toBeVisible()
  if ((await opened.getAttribute('aria-expanded')) === 'false') await opened.tap()
  await settled(page)
}

// Whether an answer counts as read before Home lists it depends on when the board's read lands,
// so a journey that needs every line opens the fold of those opened only when there is one.
async function lines_shown(page: Page) {
  const opened = page.getByRole('button', { name: /you have opened/ })
  if ((await opened.count()) > 0 && (await opened.getAttribute('aria-expanded')) === 'false') {
    await opened.tap()
  }
  await settled(page)
}

test('an unconfirmed voice reply can be removed on Home and the next chat can send', async ({
  host, page,
}) => {
  await page.goto(host.origin + '/')
  await line(page).tap()
  const panel = sheet(page)
  const voice = /\/api\/whiteboard\/event\/voice\?/
  const pending = await hold(page, voice)
  await panel.getByRole('button', { name: 'Record a voice message' }).tap()
  const loud = panel.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
  await expect(loud.nth(5)).toBeVisible()
  await panel.getByRole('button', { name: 'Send recording' }).tap()
  const send = await pending()
  expect(send.request().postDataJSON().voice).toBeTruthy()

  // Closing alone used to hide a stuck send. Come back to a real way out on this sheet.
  const remove = panel.getByRole('button', { name: 'Remove voice message' })
  await close(page).tap()
  await expect(panel).toBeHidden()
  await opened_shown(page)
  await line(page).tap()
  await expect(panel).toBeVisible()
  // Send in another lane with the first POST still unanswered. A board-wide
  // lock can otherwise go unnoticed when the test itself breaks the connection.
  await panel.getByRole('button', { name: 'Open in chat' }).tap()
  await chat_choose(page, 'Second')
  await chat_send(page, 'Check the sea wall height')
  const other = host.poll('Second').filter((one) => one.text === '@Second Check the sea wall height')
  expect(other).toHaveLength(1)
  await chat_button(page).tap()
  await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0)
  // The sheet has the conversation. A stalled status read must not hide a
  // local recording or prevent removing it while the link is being checked.
  const statuses = new RegExp('/api/status\\?session=' + host.session + '$')
  const checking = await hold(page, statuses)
  await opened_shown(page)
  await line(page).tap()
  await expect(panel).toBeVisible()
  const status = await checking()
  await send.abort('failed')
  await expect(remove).toBeEnabled({ timeout: action_ms })
  await remove.tap()
  await expect(remove).toHaveCount(0)
  await status.continue()
  await field(page).fill('Use the north pier')
  await expect(send_button(page)).toBeEnabled()
  await field(page).fill('')
  await panel.getByRole('button', { name: 'Open in chat' }).tap()
  await chat_choose(page, 'Second')
  await chat_send(page, 'Measure the sea wall')
  const delivered = host.poll('Second').filter((one) => one.text === '@Second Measure the sea wall')
  expect(delivered).toHaveLength(1)
})

// Return the first matching request, still unanswered. The caller decides when it ends.
async function hold(page: Page, path: RegExp) {
  let accept!: (route: Route) => void
  const held = new Promise<Route>((resolve) => { accept = resolve })
  // Keep interception active until teardown. Removing the last route can
  // release other requests still being held when this one finishes.
  let first = true
  await page.route(path, (route) => {
    if (!first) return route.fallback()
    first = false
    accept(route)
  })
  return () => soon(held, navigation_ms)
}

test('a restart during send leaves a working retry and delivers once', async ({ host, page }) => {
  const { origin, session, cli } = host
  await page.goto(origin + '/s/' + session)
  await chat_open(page)
  // Keep the first agent's answers waiting for the Home journey in any test order.
  await chat_choose(page, 'Second')
  const event = /\/api\/whiteboard\/event\/v2\?/
  const posted = await hold(page, event)
  const words = 'Mark the deepest channel'
  await field(page).fill(words)
  await send_button(page).tap()
  const pending = await posted()
  const request = pending.request().postDataJSON()
  expect(cli('stop').status).toBe('success')
  await pending.abort('connectionreset')
  const go = mine(page, words).getByRole('button', { name: 'Send again' })
  await expect(go).toBeVisible()
  await expect(mine(page, words).getByRole('button', { name: 'Discard' })).toBeEnabled()
  // The page smooths over short disconnects. An enabled button can still belong
  // to the old connection. Observe the new board answering this same page.
  let reconnected = false
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== path_sync) return
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('{"type":"connect"')) reconnected = true
    })
  })
  const port = new URL(origin).port
  expect(cli('start', '--port', port, '--no-open').status).toBe('success')
  await expect.poll(() => reconnected, { timeout: action_ms }).toBe(true)
  await expect(go).toBeEnabled()
  const [replay] = await Promise.all([page.waitForRequest(event), go.tap()])
  expect(replay.postDataJSON()).toEqual(request)
  await expect(go).toHaveCount(0)
  await expect(mine(page, words)).toHaveAttribute('data-local', 'false')
  const delivered = host.poll('Second').filter((one) => one.request_id === request.request_id)
  expect(delivered).toHaveLength(1)
  await field(page).fill('Continue')
  await expect(send_button(page)).toBeEnabled()
})

// Hold the touch where it landed while the delayed list paints. A locator.tap() here would
// move with the target and conceal the very fault this journey is for.
async function tap_during_update(page: Page, button: Locator, update: () => void) {
  const box = (await button.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    update()
    await page.waitForFunction(({ point, older }) => {
      const under = document.elementFromPoint(point.x, point.y)?.closest('.lines__row')
      return under?.querySelector('.lines__what')?.textContent === older
    }, { point, older }, { timeout: action_ms })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await cdp.detach()
  }
}

test('stalled reads leave Close usable and a late Home list opens the line tapped', async ({
  host, page,
}) => {
  const follow = await hold(page, /\/api\/follow$/)
  const chat = /\/api\/whiteboard\/chat\?/
  // Hold later watches on the shared socket as well as the first HTTP reads.
  // The socket stays responsive. Closing only the sheet must release its watches.
  const watches = new Map<number, string>()
  const watching = (path: RegExp) => [...watches.values()].some((value) => path.test(value))
  let shared: WebSocketRoute | null = null
  await page.routeWebSocket(/\/api\/held$/, (socket) => {
    shared = socket
    socket.onMessage((message) => {
      const said = held_said_read(String(message))
      if (!said) throw new Error('Invalid watch')
      if ('ping' in said) socket.send(held_pong)
      else if ('gone' in said) watches.delete(said.gone)
      else watches.set(said.ask, said.path)
    })
  })
  // The sheet and its composer share the first read. Keep it unanswered until both leave.
  const stalled = new Set<Request>()
  page.on('requestfailed', (request) => stalled.delete(request))
  await page.route(chat, (route) => { stalled.add(route.request()) })
  // Simulate two neighbouring lines. Only the newest disappears during the touch.
  const path = /\/api\/latest$/
  const news = { ...host.news }
  const ask = news.asks.find((item) => item.title === tapped)
  if (!ask) throw new Error('Expected the seeded answer on Home')
  expect(ask.state).toBe('check')
  const before = { ...ask, id: '018f1f2e-7b3c-7a11-8a22-0123456789a2', title: newer, who: 'Alder' }
  const after = { ...ask, id: '018f1f2e-7b3c-7a11-8a22-0123456789a0', title: older, who: 'Birch' }
  news.asks = [before, ask, after]
  await page.route(path, (route) => route.fulfill({ json: news }))
  await page.goto(host.origin + '/')
  await expect(line(page)).toBeVisible()
  const waiting = await follow()
  expect(waiting.request().method()).toBe('GET')
  await line(page).tap()
  await expect.poll(() => stalled.size, { timeout: action_ms }).toBe(1)
  await close(page).tap()
  await expect(sheet(page)).toBeHidden()
  await expect.poll(() => stalled.size, { timeout: action_ms }).toBe(0)
  await page.unroute(chat)
  await waiting.continue()

  // Home has shown one list, and its next question waits on the socket for another.
  const listed = /\/api\/latest\?since=/
  await expect.poll(() => watching(listed), { timeout: navigation_ms }).toBe(true)
  const titles = page.getByRole('region', { name: 'Waiting for you' }).locator('.lines__what')
  const listed_titles = async () => (await titles.allTextContents()).sort()
  await expect.poll(async () => {
    await lines_shown(page)
    return listed_titles()
  }, { timeout: navigation_ms }).toEqual([newer, tapped, older].sort())
  const [asked] = [...watches].find(([, value]) => listed.test(value))!
  expect(watches.get(asked)).toBe('/api/latest?since=' + news.version)
  Object.assign(news, { asks: [ask, after], version: 'f'.repeat(16) })
  const first = await hold(page, chat)
  await lines_shown(page)
  await tap_during_update(page, line(page), () => {
    watches.delete(asked)
    shared!.send(held_answer_encode(asked, 200, 'application/json', JSON.stringify(news)))
  })
  const opened = page.locator('.ask-sheet [role="group"]').first()
  await expect(opened).toHaveAccessibleName(tapped, { timeout: action_ms })
  // Follow or Back can name Home again. The same open line still owns its
  // first read, even if the answer hasn't arrived when the address repeats.
  const answer = await first()
  await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')))
  await answer.continue()
  expect((await soon(answer.request().response()))?.ok()).toBe(true)
  await expect(sheet(page)).toContainText('Done with ' + tapped, { timeout: action_ms })
  const followed = /\/api\/follow\?since=/
  await expect.poll(() => watching(chat) && watching(followed)).toBe(true)
  await close(page).tap()
  await expect(sheet(page)).toBeHidden()
  await expect.poll(() => watching(chat), { timeout: action_ms }).toBe(false)
  expect(watching(followed)).toBe(true)
  await expect.poll(async () => {
    await lines_shown(page)
    return listed_titles()
  }, { timeout: navigation_ms }).toEqual([tapped, older].sort())
})
