// A recording waits with its chat until it is sent. As Nanda asked on 2026-12-16: paused, then
// the chat or a sheet closed, another agent's chat turned to, or the app put away, it is still
// there, and going on adds to the same recording.
//
// Run: bun run build && npx playwright test tests/voice_kept.e2e.ts

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from './journey'
import {
  board_pad,
  chat_button,
  chat_choose,
  chat_open,
  field,
  panel_arrived,
  protocol,
  read_event,
} from './whiteboard_board'
import { microphone_fake, microphone_state, microphone_wake, say } from './microphone_fake'
import { shot_checked } from './layout_faults'
import { strip_open } from './top_strip'

test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'
const spoken_ms = 1500

const row = (page: Page) => page.locator('.chat__take:not(.chat__take--picture)')
const loud = (page: Page) => page.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
const press = (page: Page, name: string) => page.getByRole('button', { name }).click()

// A make-believe microphone with someone speaking into it. A page opened afresh needs another.
async function speaker(page: Page) {
  await microphone_fake(page)
  // WebKit may drop an object nobody holds, and the make-believe microphone set on it.
  await page.evaluate(() => Object.assign(window, { devices_held: navigator.mediaDevices }))
  await say(page, true)
}

// Speaks for a while from the button named, then pauses.
async function said(page: Page, start: string) {
  const before = await loud(page).count()
  await press(page, start)
  await microphone_wake(page)
  await expect.poll(() => loud(page).count()).toBeGreaterThan(before + 8)
  await page.waitForTimeout(spoken_ms)
  await press(page, 'Pause recording')
  await waits(page)
}

async function waits(page: Page) {
  await expect(row(page)).toHaveAccessibleName('Recording paused')
  await expect(page.getByRole('button', { name: 'Continue recording' })).toBeEnabled()
}

// The seconds of sound in a saved recording, read through to its end.
function seconds_of(file: string) {
  const args = ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 'u8', '-']
  return execFileSync(ffmpeg, args).length / 8000
}

test('a paused recording outlives the chat and the page, and is gone on with', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, root, file, bound }) => {
    await chat_open(ipad)
    await speaker(ipad)
    await said(ipad, 'Record a voice message')
    const bars = await loud(ipad).count()

    await chat_button(ipad).click()
    await expect(field(ipad)).toHaveCount(0)
    await chat_open(ipad)
    await waits(ipad)
    expect(await loud(ipad).count()).toBe(bars)

    // The app ended and opened again.
    await ipad.reload()
    await chat_open(ipad)
    await speaker(ipad)
    await waits(ipad)
    expect(await loud(ipad).count()).toBe(bars)
    await said(ipad, 'Continue recording')
    expect(await loud(ipad).count()).toBeGreaterThan(bars + 8)
    await expect(row(ipad).locator('.chat__wave b')).toHaveCount(1)
    await shot_checked(ipad, 'gone-on.png')

    // Closed while still recording: what was said until then is kept.
    await press(ipad, 'Continue recording')
    await ipad.waitForTimeout(spoken_ms)
    await chat_button(ipad).click()
    await expect(field(ipad)).toHaveCount(0)
    await chat_open(ipad)
    await waits(ipad)

    await press(ipad, 'Send recording')
    const event = await read_event(root, file)
    expect(event.voice.seconds).toBeGreaterThan((3 * spoken_ms) / 1000)
    const saved = path.join(path.dirname(file), 'message')
    expect(bound('voice', '--event', event.id, '--out', saved).code).toBe('voice_saved')
    expect(Math.abs(seconds_of(saved) - event.voice.seconds)).toBeLessThan(1)
    await expect(row(ipad)).toHaveCount(0)

    // Discarded, nothing waits.
    await said(ipad, 'Record a voice message')
    await press(ipad, 'Discard recording')
    await ipad.reload()
    await chat_open(ipad)
    await expect(row(ipad)).toHaveCount(0)
  })
})

test('each agent’s chat keeps its own recording', async ({ browser, shared_board }) => {
  await shared_board.pad(browser, async ({ file, cli, session, ipad }) => {
    const second = path.join(path.dirname(file), 'second.json')
    cli('whiteboard-join', '--session', session, '--label', 'Second', '--out', second)
    await ipad.reload()
    await chat_open(ipad)
    await chat_choose(ipad, 'Agent')
    await speaker(ipad)
    await press(ipad, 'Record a voice message')
    await microphone_wake(ipad)
    await expect.poll(() => loud(ipad).count()).toBeGreaterThan(8)

    // Turned to the other chat while recording: it stays in the one it was said to.
    await chat_choose(ipad, 'Second')
    await expect(row(ipad)).toHaveCount(0)
    await said(ipad, 'Record a voice message')
    await chat_choose(ipad, 'Agent')
    await waits(ipad)
    await chat_choose(ipad, 'Second')
    await waits(ipad)
  })
})

const rail = (page: Page) => page.getByRole('complementary', { name: 'Boards' })

async function board_switch(
  page: Page,
  name: string,
  target: string,
  before_click?: () => Promise<void>,
) {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await expect(rail(page)).toBeVisible()
  await panel_arrived(rail(page))
  await before_click?.()
  await rail(page).getByRole('link', { name: new RegExp(`^${name}`) }).click()
  await expect(page).toHaveURL(new RegExp(`/s/${target}$`))
  await expect(rail(page)).toHaveCount(0)
}

async function draft_voices(page: Page, id: string): Promise<(string | undefined)[]> {
  return page.evaluate((session) => {
    const prefix = `tldraw-sync.chat.${session}`
    const voices: (string | undefined)[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!
      if (key !== prefix && !key.startsWith(`${prefix}.`)) continue
      const parsed = JSON.parse(localStorage.getItem(key)!) as { voice?: { session?: string } }
      if (parsed.voice) voices.push(parsed.voice.session)
    }
    return voices
  }, id)
}

test.describe('pinned chat across board switches', () => {
  test.use({
    except: {
      check: 'lifetime',
      reason: 'An open chat stays pinned to its board across board switches until switched.',
    },
  })

  test('a recording begun on one board stays on it after switching boards', async ({
    browser,
  }) => {
  await board_pad(browser, async ({ ipad, cli, root, file, session }) => {
    const other_file = path.join(root, 'other.json')
    const other_link = cli(
      'whiteboard-link', '--protocol', protocol, '--owner', 'other', '--out', other_file,
    )
    expect(other_link.status).toBe('success')
    const other = String(other_link.session)
    expect(other).not.toBe(session)
    expect(cli('session-rename', '--session', session, '--name', 'First board').code).toBe(
      'session_renamed',
    )
    expect(cli('session-rename', '--session', other, '--name', 'Second board').code).toBe(
      'session_renamed',
    )

    await chat_open(ipad)
    await speaker(ipad)
    await press(ipad, 'Record a voice message')
    await microphone_wake(ipad)
    await expect.poll(() => loud(ipad).count()).toBeGreaterThan(10)

    // Switch boards while the recording is still live: the open chat stays on First board until
    // explicitly switched, and stopping saves the recording to First board alone.
    await board_switch(ipad, 'Second board', other, async () => {
      await expect(row(ipad)).toHaveAccessibleName('Recording')
    })
    await ipad.locator('[aria-controls="chat-rooms"]').click()
    await ipad.locator('.chat__rooms').getByRole('button', { name: /Second board/ }).click()
    await expect(ipad.getByRole('button', { name: 'Record a voice message' })).toBeEnabled()
    await expect.poll(() => draft_voices(ipad, session)).toEqual([session])
    expect(await draft_voices(ipad, other)).toEqual([])
    await expect(row(ipad)).toHaveCount(0)
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)

    // Back on the board where it began, the recording waits and sends there alone.
    await board_switch(ipad, 'First board', session)
    await ipad.locator('[aria-controls="chat-rooms"]').click()
    await ipad.locator('.chat__rooms').getByRole('button', { name: /First board/ }).click()
    await panel_arrived(ipad.getByRole('complementary', { name: 'Chat' }))
    await waits(ipad)
    expect(await loud(ipad).count()).toBeGreaterThan(8)
    await press(ipad, 'Send recording')
    const event = await read_event(root, file)
    expect(event.voice.seconds).toBeGreaterThan(0)
    await expect(row(ipad)).toHaveCount(0)
    expect(cli('whiteboard-poll', '--binding', other_file, '--protocol', protocol).events).toEqual(
      [],
    )
  })
  })
})
