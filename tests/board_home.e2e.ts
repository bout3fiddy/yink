// The board's home, from the board's name in the pen's top strip: what waits, who works, the
// files, and the pages in folders. A folder is made, a page made in it, a page moved into it by
// holding it, the folder renamed and deleted from its menu, and its pages kept at the top. The
// folders are the board's: a second device sees them. There is no pages stone on the pen.

import { expect, test, type Locator, type Page } from './journey'
import { canvas_editor } from './canvas_editor'
import { board_pad, draw, ipad_landscape } from './whiteboard_board'
import { shot_checked } from './layout_faults'
import { pencil_owned } from './finger'
import { board_home_open, strip_open } from './top_strip'

const page_in_front = async (page: Page) =>
  (await canvas_editor(page)).evaluate((editor) => editor.getCurrentPageId())

// A press held still long enough to lift a row, then slid onto another and let go.
async function hold_onto(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!
  const b = (await to.boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(500)
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 - 12, { steps: 4 })
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.75, { steps: 12 })
  await page.waitForTimeout(300)
  await page.mouse.up()
}

test('pages go in folders on the board’s home, and every device sees them', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, origin, session }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await strip_open(ipad)
    await expect(ipad.getByRole('button', { name: /^Pages/ })).toHaveCount(0)

    let tree = await board_home_open(ipad)
    await expect(tree.getByRole('button', { name: /^Page 1/ })).toHaveAttribute('aria-current', 'page')
    // Empty sections are omitted completely: no empty states on Board home.
    await expect(ipad.locator('.board-home').getByRole('region', { name: 'Waiting for you' })).toHaveCount(0)
    await expect(ipad.locator('.board-home').getByRole('region', { name: 'At work' })).toHaveCount(0)
    await expect(ipad.locator('.board-home').getByRole('region', { name: 'Files' })).toHaveCount(0)
    const recent = ipad.locator('.board-home').getByRole('region', { name: 'Last visited' })
    await expect(recent.getByRole('button', { name: /^Page 1/ })).toHaveAttribute('aria-current', 'page')
    await ipad.getByRole('button', { name: 'New folder' }).click()
    await ipad.getByRole('textbox', { name: 'Folder name' }).fill('Sketches')
    await ipad.keyboard.press('Enter')
    const folder = tree.getByRole('region', { name: 'Sketches' })
    await expect(folder.getByText('No pages in it yet.')).toBeVisible()

    // A page made in the folder comes to the front, and the home goes.
    await folder.getByRole('button', { name: 'New page in Sketches' }).click()
    await expect(ipad.locator('.board-home')).toHaveCount(0)
    const second = await page_in_front(ipad)
    expect(second).not.toBe('page:page')
    tree = await board_home_open(ipad)
    await expect(folder.getByRole('button', { name: /^Page 2/ })).toHaveAttribute('aria-current', 'page')
    await shot_checked(ipad, 'board-home-ipad.png')

    // Held and slid onto the folder's name, the first page goes in it.
    await hold_onto(ipad, tree.getByRole('button', { name: /^Page 1/ }), folder.locator('.folders__name'))
    await expect(folder.getByRole('button', { name: /^Page 1/ })).toBeVisible()
    await expect(folder.locator('.rail__item')).toHaveCount(2)

    // Another device has the same folders.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
    await phone.addInitScript(pencil_owned)
    const other = await phone.newPage()
    await other.goto(`${origin}/s/${session}/draw`)
    const there = await board_home_open(other)
    await expect(there.getByRole('region', { name: 'Sketches' })).toBeVisible()
    await shot_checked(other, 'board-home-phone.png')
    // On a phone, tapping the chat button on Board home closes Board home and reveals chat,
    // and tapping it again closes chat.
    const chat_button = other.locator('.chat-toggle__button')
    await expect(chat_button).toHaveAttribute('aria-expanded', 'false')
    await chat_button.click()
    await expect(other.locator('.board-home')).toHaveCount(0)
    await expect(chat_button).toHaveAttribute('aria-expanded', 'true')
    await expect(other.locator('#board-chat')).toBeVisible()
    await chat_button.click()
    await expect(chat_button).toHaveAttribute('aria-expanded', 'false')
    await expect(other.locator('#board-chat')).toHaveCount(0)
    await phone.close()

    // Renamed and deleted from its menu, its pages stay, at the top.
    await folder.locator('.folders__name').focus()
    await ipad.keyboard.press('Shift+F10')
    await ipad.getByRole('menuitem', { name: 'Rename' }).click()
    await ipad.getByRole('textbox', { name: 'Folder name' }).fill('Drawings')
    await ipad.keyboard.press('Enter')
    const renamed = tree.getByRole('region', { name: 'Drawings' })
    await expect(renamed).toBeVisible()
    await renamed.locator('.folders__name').focus()
    await ipad.keyboard.press('Shift+F10')
    await ipad.getByRole('menuitem', { name: 'Delete folder' }).click()
    await ipad.getByRole('button', { name: 'Delete folder' }).click()
    await expect(tree.getByRole('region')).toHaveCount(0)
    await expect(tree.locator('.rail__item')).toHaveCount(2)

    // Last visited lists the newest page first and jumps straight back to an earlier page.
    const recent_now = ipad.locator('.board-home').getByRole('region', { name: 'Last visited' })
    await expect(recent_now.getByRole('button')).toHaveCount(2)
    await expect(recent_now.getByRole('button').first()).toHaveAttribute('aria-current', 'page')
    await recent_now.getByRole('button', { name: /^Page 1/ }).click()
    await expect(ipad.locator('.board-home')).toHaveCount(0)
    await expect.poll(() => page_in_front(ipad)).toBe('page:page')
  })
})
