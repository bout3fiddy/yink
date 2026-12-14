// On a phone, Home's asks hold no message with no way out, and a tap opens the card pressed.
// On 2026-12-14 an ask's sheet showed a recording under "One message is waiting above", with
// nothing above it, and a cross that did nothing: one message the computer never confirmed,
// anywhere on the board, held every chat's composer. Each chat keeps its own message now: one
// waiting in another chat holds up nothing, and one waiting here stands above the composer with
// Send again and Discard, and its recording's cross takes it back. The same day, a tap on a
// card to check opened the next card down: the column was drawn again, a card shorter, between
// the press and its click.
//
// Run: bun run build && npx playwright test tests/waiting_message.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import path from 'node:path'
import { layout_faults } from './layout_faults'
import { microphone_fake, say } from './microphone_fake'
import {
  board_linked,
  chat_choose,
  chat_open,
  field,
  field_holds,
  loose_send,
  mine,
  navigation_ms,
  protocol,
  send_button,
  type Linked,
} from './whiteboard_board'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

// An ask an agent answered, to check on Home: the board's first, or the one bound by `binding`.
async function answered({ ipad, session, cli, file }: Linked, words: string, binding = file) {
  const bound = (action: string, ...args: string[]) =>
    cli(`whiteboard-${action}`, '--binding', binding, ...args)
  await loose_send(ipad, session, words)
  const polled = bound('poll', '--protocol', protocol)
  const event = (polled.events as { id: string; text: string }[]).find(
    (one) => one.text === words,
  )!
  expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
  const done = ['--state', 'updated', '--message', `Done: ${words}`]
  expect(bound('ack', '--event', event.id, ...done).status).toBe('success')
  return event.id
}

const to_check = (page: Page) =>
  page.getByRole('region', { name: 'Now' }).locator('.work__column').nth(1)

test('a message that never confirms holds no composer with no way out', async ({ browser }) => {
  await board_linked(browser, async (board) => {
    const { root, cli, session, ipad, origin, bound } = board
    const pip = path.join(root, 'pip.json')
    const joined = cli('whiteboard-join', '--session', session, '--label', 'Pip', '--out', pip)
    expect(joined.code).toBe('joined')
    await answered(board, 'Measure the paired board')

    // A message to Pip that the computer never confirmed waits in Pip's chat.
    await ipad.reload()
    await chat_open(ipad)
    await chat_choose(ipad, 'Pip')
    await ipad.route('**/api/whiteboard/event/v2?*', (route) => route.abort('failed'), {
      times: 1,
    })
    await field(ipad).fill('For Pip, later')
    await send_button(ipad).click()
    await expect(mine(ipad, 'For Pip, later')).toContainText('Not confirmed')

    // On the phone, the first agent's ask: its composer is free, whatever waits in Pip's.
    await ipad.setViewportSize(phone)
    await ipad.goto(`${origin}/draw`)
    await microphone_fake(ipad)
    const card = to_check(ipad).getByRole('button', { name: /^Measure the paired board/ })
    await card.click({ timeout: navigation_ms })
    const sheet = ipad.getByRole('group', { name: 'Measure the paired board' })
    await expect(field(ipad)).toBeVisible({ timeout: navigation_ms })
    const waiting = sheet.getByRole('list', { name: 'Waiting to be sent' })
    await expect(waiting).toHaveCount(0)
    await expect(sheet.locator('.chat__caption')).toHaveCount(0)
    await field(ipad).fill('Thanks')
    await expect(send_button(ipad)).toBeEnabled()
    await field(ipad).fill('')

    // A recording sent from the sheet that never confirms stands above the composer, with
    // its ways on, and its cross takes it back.
    await ipad.route('**/api/whiteboard/event/voice?*', (route) => route.abort('failed'), {
      times: 1,
    })
    await sheet.getByRole('button', { name: 'Record a voice message' }).click()
    await say(ipad, true)
    await ipad.waitForTimeout(800)
    await sheet.getByRole('button', { name: 'Send recording' }).click()
    await expect(waiting).toContainText('Not confirmed', { timeout: navigation_ms })
    await expect(waiting.getByRole('button', { name: 'Send again' })).toBeEnabled()
    await expect(waiting.getByRole('button', { name: 'Discard' })).toBeEnabled()
    await expect(sheet.locator('.chat__caption')).toHaveText('One message is waiting above.')
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-recording-waiting-phone')
    const cross = sheet.getByRole('button', { name: 'Remove voice message' })
    await expect(cross).toBeEnabled()
    await cross.click()
    await expect(waiting).toHaveCount(0)
    await expect(cross).toHaveCount(0)
    await expect(sheet.locator('.chat__caption')).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Record a voice message' })).toBeEnabled()

    // Words that never confirm come back to the field when let go.
    await ipad.route('**/api/whiteboard/event/v2?*', (route) => route.abort('failed'), {
      times: 1,
    })
    await field(ipad).fill('Try the relay')
    await send_button(ipad).click()
    await expect(waiting).toContainText('Try the relay')
    await field_holds(field(ipad), '')
    await waiting.getByRole('button', { name: 'Discard' }).click()
    await expect(waiting).toHaveCount(0)
    await field_holds(field(ipad), 'Try the relay')

    // Sent again, the same message reaches the board once.
    await ipad.route('**/api/whiteboard/event/v2?*', (route) => route.abort('failed'), {
      times: 1,
    })
    await send_button(ipad).click()
    await expect(waiting).toContainText('Try the relay')
    await waiting.getByRole('button', { name: 'Send again' }).click()
    await expect(waiting).toHaveCount(0, { timeout: navigation_ms })
    const sent = () =>
      (bound('poll').events as { text: string }[]).filter((one) => one.text.endsWith('relay'))
    await expect.poll(() => sent().length).toBe(1)
  })
})
