import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import jsQR from 'jsqr'
import { plain_text_read } from '../src/client/plain_text'
import { whiteboard_path, whiteboard_protocol } from '../src/shared/whiteboard'
import { daemon_started, port_free, worker_daemons } from './board_child'
import { editor_canvas } from './canvas_editor'
import { finger_after_drag, finger_draw, pencil_owned } from './finger'
import { pixels_read, type Box } from './screen_pixels'

export const protocol = String(whiteboard_protocol)

export const action_ms = 5_000
export const navigation_ms = 10_000
export const step_long_ms = 60_000
const step_ms = 30_000
const command_ms = 30_000

export function soon<T>(work: Promise<T>, wait_ms = action_ms): Promise<T> {
  const late = new Error(`No answer from the browser within ${wait_ms}ms.`)
  let timer: ReturnType<typeof setTimeout> | undefined
  const overdue = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(late), wait_ms)
  })
  return Promise.race([work, overdue]).finally(() => clearTimeout(timer))
}

export type Cli = (...args: string[]) => any

type Host = {
  root: string
  file: string
  cli: Cli
  bound: Cli
  draw_url: string
  session: string
  origin: string

  linked: Record<string, unknown>
}

export type Pad = Host & { ipad: Page }
export type Linked = Pad & { stage: Page }

export const ipad_portrait = { width: 820, height: 1180 }
export const ipad_landscape = { width: 1180, height: 820 }

export const ipad_narrow = { width: 375, height: 800 }

export function command(root: string, ...args: string[]) {
  return command_at(process.cwd(), root, ...args)
}

export async function start_disposable(root: string, cwd = process.cwd()) {
  const start = (port: number) =>
    command_async(cwd, root, 'start', '--no-open', '--port', String(port))
  let port = await port_free()
  let started = await start(port)

  for (let tries = 1; tries < 3 && started.code === 'port_busy'; tries += 1) {
    port = await port_free()
    started = await start(port)
  }

  expect(started.status, `${started.code}: ${brief(started.message)}`).toBe('success')
  daemon_started(root, started.pid)
  expect(started.port).toBe(port)
}

export async function read_event(root: string, binding: string) {
  const workflow = command(root, 'whiteboard-directives', '--binding', binding)
  expect(workflow.version).toBe(2)
  const [executable, ...args] = workflow.argv.stream
  expect(executable).toBe('yink')
  const child = spawn(process.env.BUN ?? 'bun', ['src/cli/main.ts', ...args], {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: navigation_ms,
    killSignal: 'SIGKILL',
  })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })

  try {
    const next = await Promise.race([
      lines[Symbol.asyncIterator]().next(),
      closed.then(() => {
        throw Error('Listener exited before delivery.')
      }),
    ])

    if (next.done) throw Error('Listener closed stdout before delivery.')

    return JSON.parse(next.value)
  } finally {
    child.kill('SIGTERM')
    lines.close()
    const [code] = await closed
    expect(code).toBe(0)
  }
}

function command_options(cwd: string, root: string) {
  return {
    cwd,
    env: { ...process.env, BOARD_DATA_DIR: root, PATH: `${root}:${process.env.PATH}` },
    timeout: command_ms,
    encoding: 'utf8' as const,
    maxBuffer: 1024 * 1024,
  }
}

export async function answer_given(root: string, file: string, event: string, text: string) {
  return command_async(process.cwd(), root, 'whiteboard-ack', '--binding', file,
    '--event', event, '--state', 'updated', '--message', text)
}

async function command_async(cwd: string, root: string, command: string, ...rest: string[]) {
  const args = ['src/cli/main.ts', command, ...rest, '--json']
  const options = command_options(cwd, root)
  const output = await new Promise<string>((resolve, reject) => {
    const start = Date.now()
    const child = execFile(process.env.BUN ?? 'bun', args, options, (error, stdout) => {
      if (!error) return resolve(stdout)
      if (command === 'start' && typeof error.code === 'number' && stdout) return resolve(stdout)
      const code = error.signal ?? error.code ?? 'unknown'
      reject(new Error(`yink ${command} failed (${code}) after ${Date.now() - start} ms`))
    })
    child.stdin?.end()
  })
  return JSON.parse(output)
}

export function command_at(cwd: string, root: string, ...args: string[]) {
  const start = Date.now()
  const options = command_options(cwd, root)
  const result = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', ...args, '--json'], options)

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code ?? 'unknown'
    throw Error(`yink ${args[0]} failed (${code}) after ${Date.now() - start} ms`)
  }
  if (typeof result.stdout !== 'string' || result.stdout.trim() === '') {
    throw Error(`yink ${args[0]} exited ${result.signal ?? result.status} and printed nothing.`)
  }

  const reply = JSON.parse(result.stdout)
  if (args[0] === 'start' && reply.status === 'success') daemon_started(root, reply.pid)
  return reply
}

function brief(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<address>')
    .split('\n')
    .slice(0, 3)
    .join(' | ')
    .slice(0, 400)
}

export async function step<T>(
  name: string,
  body: () => Promise<T>,
  timeout_ms = step_ms,
): Promise<T> {
  console.log(`  step: ${name}`)
  return test.step(name, body, { timeout: timeout_ms })
}

export type Phase = readonly [name: string, run: () => Promise<void>]

export async function phases(settle: () => Promise<void>, list: readonly Phase[]) {
  const failed: { name: string; error: unknown }[] = []

  for (const [name, run] of list) {
    try {
      await step(name, async () => {
        await settle()
        await run()
      })
    } catch (error) {
      failed.push({ name, error })
      console.log(`  failed: ${name}: ${brief(error)}`)
    }
  }

  const first = failed[0]

  if (first === undefined) return

  const names = failed.map((failure) => failure.name).join('; ')

  if (first.error instanceof Error) {
    first.error.message = `${failed.length} of ${list.length} phases failed (${names}). First: ${
      first.error.message
    }`
  }

  throw first.error
}

export async function rail_new(list: Locator, what: 'New board' | 'New project', name = '') {
  await list.getByRole('button', { name: 'New', exact: true }).click()
  await list.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: what }).click()

  if (what === 'New board') await board_name_enter(list, name)
}

export async function board_name_enter(list: Locator, name = '') {
  const field = list.getByRole('textbox', { name: 'Board name' })
  await field.fill(name)
  await field.press('Enter')
}

export async function rail_rest(list: Locator) {
  await list.evaluate((rail) =>
    Promise.allSettled(rail.getAnimations({ subtree: true }).map((motion) => motion.finished)),
  )
}

export const chat_button = (page: Page) => page.getByRole('button', { name: /^Chat/ })

export const standing_trouble = (page: Page) => page.locator('.chat__standing:not([data-present])')
export const field = (page: Page) => page.getByRole('textbox', { name: 'Message to agent' })

export async function field_holds(box: Locator, words: string) {
  await expect.poll(() => box.evaluate(plain_text_read), {
    intervals: [16, 32, 50, 100, 250],
  }).toBe(words)
}

export const send_button = (page: Page) => page.getByRole('button', { name: 'Send', exact: true })

export const send_ready = (page: Page) => page.locator('.chat__send:enabled')
export const selection_button = (page: Page) =>
  page.getByRole('button', {
    name: /^(Add attachment|Inspect attachment)/,
  })

export async function attach_shapes(page: Page) {
  await selection_button(page).tap()
  await page.getByRole('menuitem', { name: /selected shape/ }).tap()
  await expect(selection_button(page)).toHaveAccessibleName(/^Inspect attachment/)
}

export async function select_stroke(ipad: Page) {
  await ipad.getByRole('button', { name: 'Pen', exact: true }).click()
  await stroke(ipad, { x: 300, y: 305 }, { x: 0, y: 0 })
}

export const chat_pill = (page: Page) => page.locator('.chat__switch')
export const pill_name = (page: Page) => page.locator('.chat__switch-name')
export const chats_list = (page: Page) => page.getByRole('group', { name: 'Chats' })

export const room = (page: Page, name: string) =>
  chats_list(page)
    .locator('.chat__room')
    .filter({ has: page.locator('.chat__room-name', { hasText: new RegExp(`^${name}$`) }) })
export const room_names = (page: Page) => chats_list(page).locator('.chat__room-name')

export async function chats_open(page: Page) {
  const pill = chat_pill(page)

  await panel_arrived(pill)
  if ((await pill.getAttribute('aria-expanded')) !== 'true') await pill.tap()

  await expect(chats_list(page)).toBeVisible()
}

export async function chat_choose(page: Page, name: string) {
  await chats_open(page)
  await room(page, name).click()
  await expect(chats_list(page)).toHaveCount(0)
  await expect(pill_name(page)).toHaveText(name)
}

export async function loose_send(page: Page, session: string, words: string) {
  const status = await page.evaluate(
    async ({ url, words }) => {
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      let time = Date.now()

      for (let i = 5; i >= 0; i--) {
        bytes[i] = time % 256
        time = Math.floor(time / 256)
      }

      bytes[6] = 0x70 | (bytes[6]! & 15)
      bytes[8] = 0x80 | (bytes[8]! & 63)
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      const cut = [0, 8, 12, 16, 20, 32]
      const request_id = cut.slice(1).map((end, i) => hex.slice(cut[i], end)).join('-')
      const generation = document.documentElement.dataset.boardGeneration
      const body = { kind: 'sketch_notify', request_id, include_sketch: false, text: words }
      const response = await fetch(url, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          ...(generation && { 'x-board-generation': generation }),
        },
      })
      await response.body?.cancel()
      return response.status
    },
    { url: `${whiteboard_path}event/v2?session=${session}`, words },
  )
  expect(status).toBe(200)
}

export const messages = (page: Page) => page.getByRole('log', { name: 'Messages' })
export const mine = (page: Page, text: string | RegExp) =>
  messages(page).locator('.chat__mine').filter({ hasText: text })
export const answers = (page: Page, text: string | RegExp) =>
  messages(page).locator('.chat__answer').filter({ hasText: text })

export const retired_controls = (page: Page) =>
  page
    .getByRole('button', { name: /^(Agent note|Notifications|Replace sketchboard)/ })
    .or(page.getByRole('tab'))
    .or(page.getByRole('tablist'))
    .or(page.locator('dialog.notepad, .dock, .inbox, .views, .agent-pane'))

export async function home_opened_show(page: Page) {
  const home = page.getByRole('main', { name: 'Home' })
  const opened = home.getByRole('button', { name: /you have opened/ })
  await expect(opened).toBeVisible({ timeout: navigation_ms })

  if ((await opened.getAttribute('aria-expanded')) !== 'true') await opened.click()

  await expect(opened).toHaveAttribute('aria-expanded', 'true')
}

export async function home_line(page: Page, title: RegExp): Promise<Locator> {
  const home = page.getByRole('main', { name: 'Home' })
  const waiting = home.getByRole('region', { name: 'Waiting for you' })
  const line = waiting.getByRole('button', { name: title })
  const opened = home.getByRole('button', { name: /you have opened/ })
  await expect(line.or(opened).first()).toBeVisible({ timeout: navigation_ms })

  if (!(await line.isVisible())) await home_opened_show(page)

  await expect(line).toBeVisible()
  return line
}

export const surface = (page: Page) => page.getByRole('region', { name: 'Canvas' })

export async function chat_open(page: Page) {
  if ((await chat_button(page).getAttribute('aria-expanded')) !== 'true') {
    await chat_button(page).click()
  }

  await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(field(page)).toBeVisible()

  await panel_arrived(page.getByRole('complementary', { name: 'Chat' }))
}

export async function panel_arrived(panel: Locator) {
  await expect
    .poll(() =>
      panel.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((motion) => motion.finished))
        return element.isConnected &&
          element.getAnimations().every((motion) => motion.playState === 'finished')
      }),
    )
    .toBe(true)
}

export async function sketch_open(page: Page) {
  if ((await chat_button(page).getAttribute('aria-expanded')) === 'true') {
    await chat_button(page).click()
  }

  await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'false')
  const panel = page.getByRole('complementary', { name: 'Chat', includeHidden: true })
  await expect.poll(() => panel.count(), {
    intervals: [100, 50, 25, 25, 32, 50, 100, 250],
    message: 'Chat drawer should unmount when the canvas reopens',
  }).toBe(0)
}

export async function phone_open(browser: Browser, url: string) {
  const context = await browser.newContext({ viewport: { width: 393, height: 659 }, hasTouch: true })
  const page = await context.newPage()
  await page.addInitScript(() => {
    if (!navigator.maxTouchPoints) Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
  })
  await page.goto(url)
  await expect(editor_canvas(page)).toBeVisible()
  return { context, page }
}

export async function phone_after_play(phone: Page) {
  await chat_button(phone).tap()
  await expect(chat_button(phone)).toHaveAttribute('aria-expanded', 'true')
  await sketch_open(phone)
  const pen = phone.getByRole('button', { name: 'Pen', exact: true })
  await pen.tap()
  await expect(pen).toHaveAttribute('aria-pressed', 'true')
  const menu = phone.getByRole('button', { name: 'Menu', exact: true })
  if (phone.context().browser()?.browserType().name() === 'chromium') {
    await finger_draw(phone, { x: 190, y: 490 }, -90)
    await expect(phone.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(1)
    await finger_after_drag(phone, menu)
    await expect(phone.getByRole('button', { name: 'Boards' })).toBeVisible()
    await phone.keyboard.press('Escape')
  }
  await menu.tap()
  await expect(phone.getByRole('button', { name: 'Boards' })).toBeVisible()
}

export async function chat_send(page: Page, words: string, with_selection = false) {
  await chat_open(page)

  const attached = page.getByRole('button', { name: /^Inspect attachment/ })

  if (with_selection && !(await attached.count())) await attach_shapes(page)

  await expect(attached).toHaveCount(with_selection ? 1 : 0)
  await field(page).fill(words)
  await send_button(page).click()
  await field_holds(field(page), '')
  await expect(attached).toHaveCount(0)

  await expect(field(page)).toHaveAttribute('aria-readonly', 'false')
}

export type Rect = Box & { width: number; height: number }

export type Mark = {
  own: boolean
  covered: number
  sketch: boolean
  drawn_over: boolean
  from_right: number
  from_bottom: number
  width: number
  height: number
}

export function marks(page: Page): Promise<Mark[]> {
  return page.evaluate(() => {
    const chrome = '.chat, .drawer, .strip, .title, .corner, .key, .notice'
    const round = (value: number) => Math.round(value * 100) / 100
    const found: Mark[] = []

    for (const mark of document.querySelectorAll('[data-testid^="tl-watermark"]')) {
      const pane = mark.closest('.surface')!

      if (getComputedStyle(pane).visibility !== 'visible') continue

      const whole = mark.getBoundingClientRect()
      const frame = pane.getBoundingClientRect()

      const box = {
        left: Math.max(whole.left, frame.left),
        right: Math.min(whole.right, frame.right),
        top: Math.max(whole.top, frame.top),
        bottom: Math.min(whole.bottom, frame.bottom),
      }
      const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
      const meets = (element: Element) => {
        const other = element.getBoundingClientRect()
        const apart =
          other.right <= box.left ||
          other.left >= box.right ||
          other.bottom <= box.top ||
          other.top >= box.bottom
        return other.width > 0 && other.height > 0 && !apart
      }
      const covered = [...document.querySelectorAll(chrome)].filter(meets).length
      const canvas = pane.querySelector('.tl-canvas')
      found.push({
        own: hit !== null && mark.contains(hit),
        covered,
        sketch: pane.classList.contains('surface'),

        drawn_over: canvas !== null && meets(canvas),
        from_right: round(frame.right - whole.right),
        from_bottom: round(frame.bottom - whole.bottom),
        width: round(box.right - box.left),
        height: round(box.bottom - box.top),
      })
    }

    return found
  })
}

export async function expect_marks_clear(page: Page, count: number): Promise<Mark[]> {
  const wrong = (mark: Mark) => !mark.own || mark.covered > 0 || mark.width <= 0 || mark.height <= 0

  await expect
    .poll(async () => {
      const found = await marks(page)
      return { count: found.length, wrong: found.filter(wrong) }
    })
    .toEqual({ count, wrong: [] })
  return marks(page)
}

function enlarged(data: Buffer, width: number, times: number, soft: boolean): Uint8ClampedArray {
  const height = data.length / 4 / width
  const wide = width * times
  const large = new Uint8ClampedArray(data.length * times * times)
  const at = (x: number, y: number, channel: number) => {
    const column = Math.min(width - 1, Math.max(0, x))
    const row = Math.min(height - 1, Math.max(0, y))
    return data[(row * width + column) * 4 + channel]!
  }

  for (let index = 0; index < large.length; index += 1) {
    const [channel, pixel] = [index % 4, Math.floor(index / 4)]
    const x = ((pixel % wide) + 0.5) / times - 0.5
    const y = (Math.floor(pixel / wide) + 0.5) / times - 0.5

    if (!soft) {
      large[index] = at(Math.round(x), Math.round(y), channel)
      continue
    }

    const [left, top] = [Math.floor(x), Math.floor(y)]
    const [fx, fy] = [x - left, y - top]
    const above = at(left, top, channel) * (1 - fx) + at(left + 1, top, channel) * fx
    const below = at(left, top + 1, channel) * (1 - fx) + at(left + 1, top + 1, channel) * fx
    large[index] = above * (1 - fy) + below * fy
  }

  return large
}

const looks = [
  [1, false],
  [2, true],
  [2, false],
  [3, true],
  [4, true],
  [3, false],
  [4, false],
] as const

function code_read(data: Buffer, width: number, height: number): string | null {
  expect(data.length).toBe(width * height * 4)

  for (const [times, soft] of looks) {
    const read = jsQR(enlarged(data, width, times, soft), width * times, height * times)

    if (read !== null && read.data.length > 0) return read.data
  }

  return null
}

export async function scan(stage: Page) {
  const pair = stage.getByRole('button', { name: 'Open on a phone or tablet' })
  const qr = stage.locator('.guide__code')
  await expect(pair).toBeVisible()
  await expect(pair).toHaveText('')
  await expect(pair).toHaveAttribute('title', 'Open on a phone or tablet')
  await expect(qr).toHaveCount(0)
  await expect(stage.locator('.guide__address')).toHaveCount(0)
  await pair.press('Enter')
  await expect(qr).toBeVisible()

  const box = (await qr.boundingBox())!
  const clip = {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: Math.ceil(box.width),
    height: Math.ceil(box.height),
  }
  const { data, width, height } = await pixels_read(stage, action_ms, clip)
  const decoded = code_read(data, width, height)
  await pair.press('Escape')
  await expect(qr).toHaveCount(0)
  await expect(pair).toBeFocused()

  if (decoded === null) throw Error('The stage QR is unreadable.')

  return new URL(decoded)
}

export async function pen_take(page: Page) {
  const pen = page.getByRole('navigation', { name: 'Drawing tools' }).getByRole('button', {
    name: 'Pen',
    exact: true,
  })
  await expect(pen).toHaveAttribute('aria-pressed', 'false')
  await pen.click()
  await expect(pen).toHaveAttribute('aria-pressed', 'true')
}

export const draw = (ipad: Page) => stroke(ipad, { x: 280, y: 290 }, { x: 20, y: 15 })

export async function stroke(
  ipad: Page,
  from: { x: number; y: number },
  by: { x: number; y: number },

  during: () => Promise<void> = async () => undefined,
) {
  const cdp = await ipad.context().newCDPSession(ipad)

  try {
    for (const [n, type] of [
      'mousePressed',
      'mouseMoved',
      'mouseMoved',
      'mouseReleased',
    ].entries()) {
      if (n === 2) await during()

      await cdp.send('Input.dispatchMouseEvent', {
        type: type as 'mousePressed' | 'mouseMoved' | 'mouseReleased',
        x: from.x + n * by.x,
        y: from.y + n * by.y,
        button: 'left',
        buttons: n < 3 ? 1 : 0,
        pointerType: 'pen',
        force: 0.5,
        clickCount: 1,
      })
    }
  } finally {
    await cdp.detach()
  }
}

type StageOptions = {
  pairing?: boolean
  flags?: readonly string[]
  watch?: (ipad: Page, stage: Page) => void
}

type Screens = { ipad: Page } & (
  | { stage?: never; pairing?: never; flags?: never }
  | ({ stage: Page } & Pick<StageOptions, 'pairing' | 'flags'>)
)

async function open_link(root: string, file: string, screens?: Screens, owner = 'e2e') {
  const link = () =>
    command(
      root,
      'whiteboard-link',
      '--protocol',
      protocol,
      '--owner',
      owner,
      '--out',
      file,
      ...(screens?.flags ?? []),
    )
  const opener = path.join(root, process.platform === 'darwin' ? 'open' : 'xdg-open')
  if (screens?.pairing) {
    fs.writeFileSync(opener, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    expect(link().code).toBe('stage_closed')
  }
  const record = '#!/bin/sh\nprintf "%s" "$1" > "$BOARD_DATA_DIR/opened"\n'
  if (screens?.pairing || !fs.existsSync(opener)) {
    fs.writeFileSync(opener, record, { mode: 0o700 })
  }
  const linked = link()
  expect(linked.status).toBe('success')
  expect(fs.readFileSync(path.join(root, 'opened'), 'utf8')).toBe(linked.stage_url)
  const printed = new URL(String(linked.draw_url))
  expect(printed.pathname).toBe(`/s/${linked.session}`)
  const origin = new URL(linked.stage_url).origin
  const draw_url = origin + printed.pathname
  const host = { linked, origin, draw_url, session: String(linked.session) }
  if (!screens) return host
  const { stage, ipad, pairing } = screens
  if (!pairing) {
    await Promise.all([stage?.goto(linked.stage_url), ipad.goto(draw_url)])
    await Promise.all([
      stage && expect(stage.getByRole('button', { name: 'Open on a phone or tablet' })).toBeVisible(),
      pen_take(ipad),
    ])
    await expect(standing_trouble(ipad)).toHaveCount(0)
    return host
  }
  expect(link().session).toBe(linked.session)
  await stage.goto(linked.stage_url)
  const scanned = await scan(stage)

  expect(scanned.search).toMatch(/^\?device=[0-9a-f]{32}$/)
  expect(scanned.href).toBe(`${scanned.origin}/${scanned.search}`)
  expect([scanned.protocol, scanned.port]).toEqual([printed.protocol, printed.port])
  expect(scanned.hash + scanned.username).toBe('')
  await ipad.goto(draw_url)
  await chat_open(ipad)

  await expect(standing_trouble(ipad)).toHaveCount(0)
  await expect(chat_pill(ipad)).toHaveAccessibleName('Agent, not connected. Chats')
  await expect(chat_button(ipad)).toHaveAccessibleName(/^Chat\W+no agent connected$/)
  await expect(field(ipad)).toHaveAttribute('aria-placeholder', 'Message')
  await field(ipad).fill('Hello')
  await expect(send_button(ipad)).toBeEnabled()
  await ipad.reload()

  await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
  await field_holds(field(ipad), 'Hello')
  await expect(send_button(ipad)).toBeEnabled()
  expect(new URL(ipad.url()).hash.length).toBe(0)

  await expect(field(ipad)).not.toBeFocused()
  await field(ipad).fill('')
  await expect(send_ready(ipad)).toHaveCount(0)
  await sketch_open(ipad)
  await pen_take(ipad)
  return host
}

export function board_from_qr(browser: Browser, journey: (board: Linked) => Promise<void>) {
  return board_linked(browser, journey, { pairing: true })
}

export async function board_linked(
  browser: Browser,
  journey: (board: Linked) => Promise<void>,
  options: StageOptions = {},
) {
  return with_board((open) => linked_run(browser, open, journey, options))
}

export async function board_pad(browser: Browser, journey: (board: Pad) => Promise<void>) {
  return with_board((open) => pad_run(browser, open, journey))
}

export function board_host(journey: (board: Host) => Promise<void>) {
  return with_board(async (open) => journey(await open()))
}

export type SharedBoard = {
  linked: (
    browser: Browser,
    journey: (board: Linked) => Promise<void>,
    options?: StageOptions,
  ) => Promise<void>
  pad: (browser: Browser, journey: (board: Pad) => Promise<void>) => Promise<void>
  host: (journey: (board: Host) => Promise<void>) => Promise<void>
}

function linked_run(
  browser: Browser,
  open: OpenBoard,
  journey: (board: Linked) => Promise<void>,
  options: StageOptions = {},
) {
  return browser.newPage({ viewport: { width: 1440, height: 900 } }).then(async (stage) => {
    try {
      await with_ipad(browser, async (ipad) => {
        options.watch?.(ipad, stage)
        const pairing = options.pairing ?? Boolean(options.flags?.length)
        const host = await open({ ipad, stage, flags: options.flags, pairing })
        await journey({ ...host, ipad, stage })
      })
    } finally {
      await stage.close()
    }
  })
}

function pad_run(browser: Browser, open: OpenBoard, journey: (board: Pad) => Promise<void>) {
  return with_ipad(browser, async (ipad) => {
    const host = await open({ ipad })
    await journey({ ...host, ipad })
  })
}

async function with_ipad(browser: Browser, run: (ipad: Page) => Promise<void>) {
  const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  try {
    await profile.addInitScript(pencil_owned)
    await run(await profile.newPage())
  } finally {
    await profile.close()
  }
}

function page_timeouts(screens?: Screens) {
  for (const page of [screens?.stage, screens?.ipad]) {
    if (!page) continue
    page.setDefaultTimeout(action_ms)
    page.setDefaultNavigationTimeout(navigation_ms)
    page.context().setDefaultTimeout(action_ms)
    page.context().setDefaultNavigationTimeout(navigation_ms)
  }
}

function bound_cli(cli: Cli, file: string): Cli {
  return (action, ...args) =>
    cli(
      `whiteboard-${action}`,
      '--binding',
      file,
      ...(action === 'poll' ? ['--protocol', protocol] : []),
      ...args,
    )
}

export async function shared_board_start() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linked-shared-')))
  const remaining = worker_daemons(root)
  const cli: Cli = (...args) => command(root, ...args)
  const generation = `n1-${crypto.randomUUID().replaceAll('-', '')}`
  fs.writeFileSync(path.join(root, 'native.generation'), generation, { flag: 'wx' })
  let started = false
  let seq = 0

  const with_session = async (run: (open: OpenBoard) => Promise<void>) => {
    const work = fs.mkdtempSync(path.join(root, 'run-'))
    const file = path.join(work, 'binding.json')
    const owner = `e2e-${++seq}`
    const bound = bound_cli(cli, file)
    const created = { origin: '', session: '' }
    const open: OpenBoard = async (screens) => {
      page_timeouts(screens)
      const host = await step('link and open a board on the worker daemon', async () =>
        open_link(root, file, screens, owner),
      )
      created.origin = host.origin
      created.session = host.session
      return { root, file, cli, bound, ...host }
    }
    try {
      await run(open)
    } finally {
      try {
        if (created.session) {
          const headers = { 'content-type': 'application/json', 'x-board-generation': generation }
          const response = await fetch(`${created.origin}/api/sessions/delete`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ session: created.session }),
            signal: AbortSignal.timeout(action_ms),
          })
          await response.body?.cancel()
          expect(response.ok || response.status === 404, `delete ${response.status}`).toBe(true)
          const reset = await fetch(`${created.origin}/api/follow`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              kind: 'place', board: null, place: null, page: null,
              chat_open: false, lane: null, writer: 'shared-reset',
            }),
            signal: AbortSignal.timeout(action_ms),
          })
          await reset.body?.cancel()
          expect(reset.ok, `follow reset ${reset.status}`).toBe(true)
        }
      } finally {
        fs.rmSync(work, { recursive: true, force: true })
      }
    }
  }

  try {
    await start_disposable(root)
    started = true
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true })
    remaining()
    throw error
  }

  const board: SharedBoard = {
    linked: (browser, journey, options = {}) =>
      with_session((open) => linked_run(browser, open, journey, options)),
    pad: (browser, journey) => with_session((open) => pad_run(browser, open, journey)),
    host: (journey) => with_session(async (open) => journey(await open())),
  }
  const close = () => {
    try {
      if (started) expect(cli('stop').status).toBe('success')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      expect(remaining(), 'Disposable boards still running after this worker').toEqual([])
    }
  }
  return { board, close }
}

type OpenBoard = (screens?: Screens) => Promise<Host>

async function with_board(run: (open: OpenBoard) => Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linked-e2e-')))
  const file = path.join(root, 'binding.json')
  const cli: Cli = (...args) => command(root, ...args)
  const bound = bound_cli(cli, file)
  let starting = false
  try {
    const generation = `n1-${crypto.randomUUID().replaceAll('-', '')}`
    fs.writeFileSync(path.join(root, 'native.generation'), generation, { flag: 'wx' })
    starting = true
    const ready = start_disposable(root)
    const open: OpenBoard = async (screens) => {
      page_timeouts(screens)
      const host = await step('link and open a disposable board', async () => {
        await ready
        return open_link(root, file, screens)
      })
      return { root, file, cli, bound, ...host }
    }
    const results = await Promise.allSettled([ready, Promise.resolve().then(() => run(open))])
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
    }
  } finally {
    try {
      if (starting) expect(cli('stop').status).toBe('success')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}
