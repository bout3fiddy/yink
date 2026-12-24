// Send with the keyboard open. The iPhone gives no click for most presses there, so Send goes by
// the finger's lift: once, however long it was held, if it rolled a little, or came down on the
// edge beside the button. A finger drawn away sends nothing.

import type { Page } from '@playwright/test'
import { expect, test } from './journey'
import { chat_open, field, send_button } from './whiteboard_board'

type Point = { x: number; y: number }

async function press(page: Page, from: Point, to: Point, held_ms: number) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)

  try {
    await touch('touchStart', [{ ...from, id: 1 }])
    await page.waitForTimeout(held_ms)
    await touch('touchMove', [{ ...to, id: 1 }])
    await touch('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// The browser's own clicks never come, as on the iPhone; those the page makes do.
const clicks_swallowed = () =>
  addEventListener(
    'click',
    (event) => {
      if (event.isTrusted) event.stopImmediatePropagation()
    },
    true,
  )

test('one press sends typed words, held long, rolled or on the edge', async ({
  browser,
  browserName,
  shared_board,
}) => {
  test.skip(browserName === 'webkit', 'the finger is put down through Chromium')
  await shared_board.pad(browser, async ({ ipad }) => {
    await chat_open(ipad)
    await ipad.evaluate(clicks_swallowed)
    const send = send_button(ipad)
    const middle = async (words: string) => {
      await field(ipad).focus()
      await field(ipad).pressSequentially(words)
      await expect(send).toBeEnabled()
      const box = (await send.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const mine = ipad.locator('.chat__mine')
    const presses = [
      { words: 'tapped', by: { x: 0, y: 0 }, to: { x: 0, y: 0 }, held_ms: 60 },
      { words: 'held and rolled', by: { x: 0, y: 0 }, to: { x: 14, y: 6 }, held_ms: 800 },
      { words: 'on the edge', by: { x: 30, y: 30 }, to: { x: 30, y: 30 }, held_ms: 60 },
    ]

    for (const [index, { words, by, to, held_ms }] of presses.entries()) {
      const at = await middle(words)
      const from = { x: at.x + by.x, y: at.y + by.y }
      await press(ipad, from, { x: at.x + to.x, y: at.y + to.y }, held_ms)
      await expect(mine.filter({ hasText: words })).toHaveCount(1)
      await expect(field(ipad)).not.toBeFocused()

      // The guard against lost clicks waits a quarter of a second: it sends nothing again.
      await ipad.waitForTimeout(400)
      await expect(mine).toHaveCount(index + 1)
    }

    const at = await middle('kept')
    await press(ipad, at, { x: at.x - 160, y: at.y - 160 }, 60)
    await ipad.waitForTimeout(400)
    await expect(mine).toHaveCount(presses.length)
    await expect(field(ipad)).toHaveText('kept')
  })
})
