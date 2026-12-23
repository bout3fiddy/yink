// What is said or drawn goes by itself, with nothing pressed and nothing new on the screen. The
// models are away in these boards, so every rest is a patient one. Switched off, Send is pressed.

import type { Page, Route } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { hand, linger } from '../src/client/auto_send'
import { hold_ms } from '../src/client/press_hold'
import { canvas_editor } from './canvas_editor'
import { finger_hold, pencil_owned } from './finger'
import { expect, test } from './journey'
import { microphone_fake, microphone_wake, say } from './microphone_fake'
import {
  action_ms,
  board_host,
  board_pad,
  chat_open,
  chat_send,
  ipad_portrait,
  navigation_ms,
  pen_take,
  soon,
  stroke,
} from './whiteboard_board'


const drawn = '"selection"'
// After a message the microphone listens a while for words that go on from it, then closes.
const closed_ms = (linger.voice + 1.5) * 1000

// Nothing goes of itself on a board with no agent, so one listens.
function agent_listening(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const agent = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: 'ignore',
  })
  const gone = once(agent, 'close')
  return async () => {
    agent.kill('SIGTERM')
    await gone
  }
}

// What each message that leaves the page carries.
function messages_sent(page: Page) {
  const sent: string[] = []
  page.on('request', (request) => {
    const body = request.method() === 'POST' ? (request.postData() ?? '') : ''
    if (!body.includes('"sketch_notify"')) return

    const kinds = ['Talked while sketching', '"voice"', '"selection"']
    sent.push(kinds.find((kind) => body.includes(kind)) ?? 'other')
  })
  return sent
}

// What the page gives the models that hear when a turn ends: how many pieces held any sound.
// A page that never gives them sound waits the patient rest on every message (2026-12-17: an
// iPad gave none, its 16 kHz context refused the 48 kHz microphone).
function sound_given(page: Page) {
  const given = { pieces: 0, sounded: 0 }
  page.on('request', (request) => {
    if (!request.url().includes('/api/autosend') || request.method() !== 'POST') return

    const sound = (JSON.parse(request.postData() ?? '{}') as { sound?: string }).sound ?? ''
    if (sound === '') return

    given.pieces += 1
    if (Buffer.from(sound, 'base64').some((byte) => byte !== 0)) given.sounded += 1
  })
  return given
}

async function said(ipad: Page) {
  await say(ipad, true)
  await ipad.waitForTimeout(900)
  await say(ipad, false)
}

test('what is drawn or said goes by itself, and the microphone closes as it goes', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'the Pencil is drawn through Chromium')
  await board_pad(browser, async ({ ipad, cli, file, root }) => {
    const sent = messages_sent(ipad)
    const leave = agent_listening(root, file)
    try {
      const present = () =>
        expect(ipad.getByTestId('chat-presence')).toHaveAttribute('data-present', 'true')
      await present()

      // Off: drawn and left, nothing goes. The pen is in hand.
      await stroke(ipad, { x: 280, y: 290 }, { x: 20, y: 15 })
      await ipad.waitForTimeout(4500)
      expect(sent).toEqual([])

      expect(cli('feature-on', '--name', 'auto_send')).toMatchObject({ code: 'feature_on' })
      await ipad.reload()
      await present()
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      await pen_take(ipad)

      // Only drawn.
      await stroke(ipad, { x: 300, y: 400 }, { x: 30, y: 15 })
      await expect.poll(() => sent).toEqual([drawn])

      // The pen held: it goes, the chat stays put away, and the talking stops as it goes.
      await finger_hold(ipad, rail.getByRole('button', { name: 'Pen', exact: true }), hold_ms + 160)
      await microphone_wake(ipad)
      await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')
      await said(ipad)
      await expect.poll(() => sent).toEqual([drawn, 'Talked while sketching'])
      await expect(rail.locator('.strip__talk')).toBeHidden({ timeout: closed_ms })
      await expect(ipad.getByRole('button', { name: 'Send', exact: true })).toBeHidden()

      // The chat's microphone: a message goes, and words said soon after go on from it with
      // nothing pressed. Then nothing is said, and the microphone closes.
      await chat_open(ipad)
      const row = ipad.getByRole('group', { name: 'Recording', exact: true })
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      await expect(row).toBeVisible()
      await said(ipad)
      await expect.poll(() => sent.length).toBe(3)
      await said(ipad)
      await expect.poll(() => sent.length).toBe(4)
      await expect(row).toBeHidden({ timeout: closed_ms })
      expect(sent.slice(2)).toEqual(['"voice"', '"voice"'])

      // Nothing more said, nothing more goes.
      await ipad.waitForTimeout(3000)
      expect(sent).toHaveLength(4)
    } finally {
      await leave()
    }
  })
})

// Said to the chat, then a take begun before it went: only the take was sent, and the recording
// was thrown away. Both go, the words said first ahead.
test('words said to the chat go before a take begun after them', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'the pen is held through Chromium')
  await board_pad(browser, async ({ ipad, cli, file, root }) => {
    expect(cli('feature-on', '--name', 'auto_send')).toMatchObject({ code: 'feature_on' })
    const sent = messages_sent(ipad)
    const leave = agent_listening(root, file)
    try {
      await ipad.reload()
      await expect(ipad.getByTestId('chat-presence')).toHaveAttribute('data-present', 'true')
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      await pen_take(ipad)
      await chat_open(ipad)
      const row = ipad.getByRole('group', { name: 'Recording', exact: true })
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      await expect(row).toBeVisible()
      await said(ipad)
      await finger_hold(ipad, rail.getByRole('button', { name: 'Pen', exact: true }), hold_ms + 160)
      await microphone_wake(ipad)
      await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')
      await expect.poll(() => sent).toEqual(['"voice"'])
      await expect(row).toBeHidden()
      await said(ipad)
      await expect.poll(() => sent).toEqual(['"voice"', 'Talked while sketching'])
    } finally {
      await leave()
    }
  })
})

// The first try of it on an iPad was here, and nothing went: only the board's own page listened.
test('it goes by itself from the sheet on Home too, and the microphone closes with each message', async ({ browser }) => {
  await board_pad(browser, async ({ root, file, ipad, bound, cli, session, origin }) => {
    await chat_send(ipad, 'Draw the tide table.')
    const [event] = bound('poll').events
    for (const state of ['received', 'working']) {
      const working = state === 'working' ? ['--message', 'Drawing'] : []
      expect(bound('ack', '--event', event.id, '--state', state, ...working).status).toBe('success')
    }
    const leave = agent_listening(root, file)
    try {
      const there = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
      await expect.poll(there, { timeout: navigation_ms }).toBe(1)
      expect(cli('feature-on', '--name', 'auto_send')).toMatchObject({ code: 'feature_on' })
      await ipad.goto(`${origin}/`)
      await microphone_fake(ipad)
      const sent = messages_sent(ipad)
      const given = sound_given(ipad)
      const home = ipad.getByRole('main', { name: 'Home' })
      const at_work = home.getByRole('region', { name: 'At work' })
      await at_work.getByRole('button', { name: /^Agent/ }).click({ timeout: navigation_ms })
      const row = ipad.getByRole('group', { name: 'Recording', exact: true })
      for (const count of [1, 2]) {
        await ipad.getByRole('button', { name: 'Record a voice message' }).click()
        await expect(row).toBeVisible()
        await said(ipad)
        await expect.poll(() => sent).toEqual(Array(count).fill('"voice"'))
        await expect(row).toBeHidden({ timeout: closed_ms })
      }
      expect(given.sounded).toBeGreaterThan(0)
    } finally {
      await leave()
    }
  })
})

async function draw_line(
  ipad: Page,
  browser_name: string,
  from: { x: number; y: number },
  by: { x: number; y: number },
) {
  if (browser_name === 'chromium') return stroke(ipad, from, by)

  await ipad.mouse.move(from.x, from.y)
  await ipad.mouse.down()
  for (const step of [1, 2, 3]) {
    await ipad.mouse.move(from.x + step * by.x, from.y + step * by.y, { steps: 2 })
  }
  await ipad.mouse.up()
}

async function draw_ids(ipad: Page): Promise<string[]> {
  const editor = await canvas_editor(ipad)
  try {
    return await editor.evaluate((editor) =>
      editor
        .getCurrentPageShapes()
        .filter((shape) => shape.type === 'draw')
        .map((shape) => shape.id),
    )
  } finally {
    await editor.dispose()
  }
}

test('a stroke drawn while an automatic send is in flight goes out next, once', async ({
  browser,
  browserName,
}) => {
  await board_host(async ({ root, file, cli, bound, draw_url }) => {
    expect(cli('feature-on', '--name', 'auto_send')).toMatchObject({ code: 'feature_on' })
    const leave = agent_listening(root, file)
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
    try {
      await profile.addInitScript(pencil_owned)
      profile.setDefaultTimeout(action_ms)
      profile.setDefaultNavigationTimeout(navigation_ms)
      const ipad = await profile.newPage()
      ipad.setDefaultTimeout(action_ms)
      ipad.setDefaultNavigationTimeout(navigation_ms)

      const sends: { request_id: string; ids: string[] }[] = []
      let hold_first!: (route: Route) => void
      const held = new Promise<Route>((resolve) => {
        hold_first = resolve
      })
      const event_path = /\/api\/whiteboard\/event\/(crop|v2)\?/
      let confirmed = 0
      ipad.on('response', (response) => {
        if (
          response.request().method() === 'POST' &&
          event_path.test(response.url()) &&
          response.ok()
        ) {
          confirmed += 1
        }
      })
      await ipad.route(event_path, (route) => {
        if (route.request().method() !== 'POST') return route.continue()

        const body = route.request().postDataJSON() as {
          kind?: string
          request_id?: string
          selection?: { ids?: string[] }
        }
        if (body.kind !== 'sketch_notify') return route.continue()

        sends.push({
          request_id: String(body.request_id ?? ''),
          ids: [...(body.selection?.ids ?? [])],
        })
        return sends.length === 1 ? void hold_first(route) : route.continue()
      })

      await ipad.goto(draw_url)
      await pen_take(ipad)
      await expect(ipad.getByTestId('chat-presence')).toHaveAttribute('data-present', 'true')
      await expect
        .poll(() =>
          ipad.evaluate(() => {
            const raw = localStorage.getItem('yink.kept.features')
            return raw ? JSON.parse(raw).features?.auto_send === true : false
          }),
        )
        .toBe(true)
      await ipad.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      )

      await draw_line(ipad, browserName, { x: 240, y: 360 }, { x: 30, y: 15 })
      await expect.poll(() => draw_ids(ipad)).toHaveLength(1)
      const [first_id] = await draw_ids(ipad)

      // Hold the first send open while a second stroke is drawn; release it and confirm the next.
      const first = await soon(held, navigation_ms)
      expect(sends).toHaveLength(1)
      expect(sends[0]!.ids).toEqual([first_id])

      await draw_line(ipad, browserName, { x: 480, y: 520 }, { x: 30, y: 15 })
      await expect.poll(() => draw_ids(ipad)).toHaveLength(2)
      const second_id = (await draw_ids(ipad)).find((id) => id !== first_id)!
      expect(sends).toHaveLength(1)

      await first.continue()
      await expect.poll(() => confirmed).toBe(2)
      expect(sends.map((one) => one.ids)).toEqual([[first_id], [second_id]])
      expect(sends[1]!.request_id).not.toBe(sends[0]!.request_id)

      // Nothing more drawn, nothing more goes.
      await ipad.waitForTimeout(hand.paper_least * 1000 + 300)
      expect(sends).toHaveLength(2)
      expect(confirmed).toBe(2)
      const polled = bound('poll').events as {
        request_id: string
        selection?: { ids?: string[] }
      }[]
      expect(
        polled.map((event) => ({ request_id: event.request_id, ids: event.selection?.ids })),
      ).toEqual(sends)
    } finally {
      try {
        await profile.close()
      } finally {
        await leave()
      }
    }
  })
})
