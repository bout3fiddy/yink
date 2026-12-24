// Every page lies behind the chat at its full width: a board's home, Home and Settings stand
// still, word for word, as the chat comes and as its edge is drawn wider.

import { expect, test, type Locator, type Page } from './journey'
import { board_pad, chat_open, ipad_landscape, navigation_ms } from './whiteboard_board'
import { board_home_open } from './top_strip'

test.use({
  trace: 'off',
  except: {
    check: 'lifetime',
    reason: 'A pinned chat stays open across Home navigation.',
  },
})

// The place of the page and of everything in it that has words.
const laid_out = (place: Locator) =>
  place.evaluate((root) => {
    const parts = [root, ...root.querySelectorAll('h1, h2, h3, p, button, a')]
    return parts.map((part) => {
      const { x, y, width, height } = part.getBoundingClientRect()
      return [x, y, width, height].map(Math.round).join(' ')
    })
  })

// What a page asks the computer for has come: its parts stand where they did a moment ago.
async function settled(place: Locator) {
  let last = ''
  await expect
    .poll(
      async () => {
        const seen = last
        last = (await laid_out(place)).join()
        return last === seen
      },
      { intervals: [400], timeout: navigation_ms },
    )
    .toBe(true)
}

async function stands_still(page: Page, place: Locator) {
  await expect(place).toBeVisible({ timeout: navigation_ms })
  const whole = await page.locator('.board').evaluate((board) => board.clientWidth)
  expect((await place.boundingBox())!.width).toBe(whole)

  const drawer = page.locator('#board-chat')
  await settled(place)
  const before = await laid_out(place)
  const narrow = (await drawer.boundingBox())!.width
  const edge = (await drawer.locator('.chat-edge').boundingBox())!
  const x = edge.x + edge.width / 2
  const y = edge.y + edge.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 120, y, { steps: 6 })
  expect((await drawer.boundingBox())!.width).toBeGreaterThan(narrow + 80)
  expect(await laid_out(place)).toEqual(before)
  await page.mouse.move(x, y, { steps: 6 })
  await page.mouse.up()
  expect(await laid_out(place)).toEqual(before)
}

test('a board’s home, Home and Settings stand still behind the chat', async ({ browser }) => {
  await board_pad(browser, async ({ ipad: page }) => {
    await page.setViewportSize(ipad_landscape)
    await chat_open(page)
    await board_home_open(page)
    await stands_still(page, page.locator('.board-home'))
    await page.screenshot({ path: test.info().outputPath('board-home.png') })

    await page
      .getByRole('link', { name: 'Home' })
      .or(page.getByRole('button', { name: 'Home', exact: true }))
      .first()
      .click()
    const home = page.getByRole('main', { name: 'Home' })
    await expect(home).toBeVisible({ timeout: navigation_ms })
    await stands_still(page, home)

    await page
      .getByRole('link', { name: 'Settings' })
      .or(page.getByRole('button', { name: 'Settings' }))
      .first()
      .click()
    await stands_still(page, page.getByRole('main', { name: 'Settings' }))
    await page.screenshot({ path: test.info().outputPath('settings.png') })
  })
})
