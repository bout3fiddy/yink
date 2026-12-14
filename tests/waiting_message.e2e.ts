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

// A microphone that hears a steady tone. Its sound is made as the press asks for it: WebKit lets
// a page's sound play only from a press (as in voice_recovery.e2e.ts).
async function microphone_tone(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: async () => {
          const context = new AudioContext()
          const out = context.createMediaStreamDestination()
          const tone = context.createOscillator()
          const gain = context.createGain()
          gain.gain.value = 0.3
          tone.connect(gain).connect(out)
          tone.start()
          void context.resume()
          return out.stream
        },
      },
    })
  })
}

const to_check = (page: Page) =>
  page.getByRole('region', { name: 'Now' }).locator('.work__column').nth(1)

// The next messages sent go as told: lost on the way, or answered only after the board's chat
// has given the page its own copy. One route for all of them: a route put in place of a spent
// one can be dropped, and the message then goes to the computer after all.
async function sends_steered(page: Page) {
  const ahead: ('lost' | 'late')[] = []
  await page.route(/\/api\/whiteboard\/event\/(v2|voice)\?/, async (route) => {
    const how = ahead.shift()

    if (how === undefined) return route.continue()

    if (how === 'lost') return route.abort('failed')

    const response = await route.fetch()
    await page.waitForTimeout(1500)
    return route.fulfill({ response })
  })
  return (how: 'lost' | 'late') => void ahead.push(how)
}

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
    const next = await sends_steered(ipad)
    next('lost')
    await field(ipad).fill('For Pip, later')
    await send_button(ipad).click()
    await expect(mine(ipad, 'For Pip, later')).toContainText('Not confirmed')

    // On the phone, the first agent's ask: its composer is free, whatever waits in Pip's.
    await ipad.setViewportSize(phone)
    await ipad.goto(`${origin}/draw`)
    await microphone_tone(ipad)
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
    next('lost')
    await sheet.getByRole('button', { name: 'Record a voice message' }).click()
    const heard = sheet.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => heard.count(), { timeout: navigation_ms }).toBeGreaterThan(5)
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
    next('lost')
    await field(ipad).fill('Try the relay')
    await send_button(ipad).click()
    await expect(waiting).toContainText('Try the relay')
    await field_holds(field(ipad), '')
    await waiting.getByRole('button', { name: 'Discard' }).click()
    await expect(waiting).toHaveCount(0)
    await field_holds(field(ipad), 'Try the relay')

    // Sent again, the same message reaches the board once.
    next('lost')
    await send_button(ipad).click()
    await expect(waiting).toContainText('Try the relay')
    await waiting.getByRole('button', { name: 'Send again' }).click()
    await expect(waiting).toHaveCount(0, { timeout: navigation_ms })
    const sent = () =>
      (bound('poll').events as { text: string }[]).filter((one) => one.text.endsWith('relay'))
    await expect.poll(() => sent().length).toBe(1)

    // An answer that comes after the chat has shown the message: the words leave the field
    // all the same. On 2026-12-14 the chat's copy settled the message first, and they stayed.
    next('late')
    await field(ipad).fill('Thanks, that is all')
    await send_button(ipad).click()
    await expect(ipad.getByRole('list', { name: 'Waiting to be sent' })).toContainText('Sending')
    await field_holds(field(ipad), '')
    await expect(ipad.getByRole('list', { name: 'Waiting to be sent' })).toHaveCount(0)
    await expect(ipad.locator('.chat__caption')).toHaveCount(0)
  })
})

// WebKit gives a tap's click to what is under the finger when it lifts. The column is drawn
// again between the press and the click, without the card above: the card pressed opens.
test('a tap opens the card pressed, though the column moved under it', async ({ browser }) => {
  await board_linked(browser, async (board) => {
    const { ipad, origin, session, root, cli } = board
    const ids = new Map<string, string>()

    // Only an agent's last answer waits to be checked: each of three agents has one.
    const asked = ['Paired board latency', 'Video and game freezes', 'Artifacts and UX']
    const bindings = [board.file]

    for (const label of ['Pip', 'Hazel']) {
      const out = path.join(root, `${label}.json`)
      const joined = cli('whiteboard-join', '--session', session, '--label', label, '--out', out)
      expect(joined.code).toBe('joined')
      bindings.push(out)
    }

    for (const [at, words] of asked.entries()) {
      ids.set(words, await answered(board, words, bindings[at]))
    }

    await ipad.setViewportSize(phone)
    await ipad.goto(`${origin}/draw`)
    const cards = to_check(ipad).locator('.work__open .work__title')
    await expect(cards).toHaveCount(3, { timeout: navigation_ms })
    const titles = await cards.allTextContents()
    const [above, pressed, below] = titles as [string, string, string]
    const box = (await cards.nth(1).boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

    // The press comes down on the second card.
    await ipad.evaluate(({ x, y }) => {
      const down = { bubbles: true, clientX: x, clientY: y, pointerType: 'touch', isPrimary: true }
      document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent('pointerdown', down))
    }, at)

    // The card above it is ticked checked elsewhere, and Home draws the column again.
    const status = await ipad.evaluate(
      async ({ url, id }) => {
        const generation = document.documentElement.dataset.boardGeneration
        const headers = {
          'content-type': 'application/json',
          ...(generation && { 'x-board-generation': generation }),
        }
        const body = JSON.stringify({ id, checked: true })
        return (await fetch(url, { method: 'POST', body, headers })).status
      },
      { url: `/api/whiteboard/event/check?session=${session}`, id: ids.get(above)! },
    )
    expect(status).toBe(200)
    await expect(cards).toHaveText([pressed, below], { timeout: navigation_ms })
    const under = () =>
      ipad.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.textContent ?? '', at)
    expect(await under()).toContain(below)

    // The finger lifts where it came down, and the click goes to what is there now.
    await ipad.evaluate(({ x, y }) => {
      const up = { bubbles: true, clientX: x, clientY: y, pointerType: 'touch', isPrimary: true }
      const there = document.elementFromPoint(x, y)!
      there.dispatchEvent(new PointerEvent('pointerup', up))
      there.dispatchEvent(new MouseEvent('click', { ...up, detail: 1 }))
    }, at)
    await expect(ipad.getByRole('group', { name: pressed })).toBeVisible()
    await expect(ipad.getByRole('group', { name: below })).toHaveCount(0)
  })
})
