import { expect, test } from './journey'
import { board_pad, chat_open } from './whiteboard_board'

test.use({ trace: 'off' })

test('a momentary drop shows no notice; a lost Mac does, until it is back', async ({ browser }) => {
  await board_pad(browser, async ({ ipad }) => {
    await chat_open(ipad)
    const notice = ipad.locator('.chat__notice')
    await ipad.evaluate(() => {
      const page = window as unknown as { noticed: number }
      page.noticed = 0
      new MutationObserver(() => {
        const shown = '.chat__notice, .chat__standing:not([data-present])'
        if (document.querySelector(shown)) page.noticed += 1
      }).observe(document.body, { subtree: true, childList: true })
    })

    for (let drop = 0; drop < 3; drop++) {
      await ipad.context().setOffline(true)
      await ipad.waitForTimeout(250)
      await ipad.context().setOffline(false)
      await ipad.waitForTimeout(900)
    }

    await ipad.waitForTimeout(1500)
    expect(await ipad.evaluate(() => (window as unknown as { noticed: number }).noticed)).toBe(0)

    await ipad.context().setOffline(true)
    await expect(notice).toContainText('Lost the computer')
    await ipad.context().setOffline(false)
    await expect(notice).toHaveCount(0)
  })
})
