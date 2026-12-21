// Both screens edit. Following a page must never take ownership of the other camera.
import { expect, test, type Page } from './journey'
import { marker_write } from './native_marker'
import { expect_framed, fit_drawing } from './one_canvas'
import { camera_rested, canvas_editor } from './canvas_editor'
import { board_linked, board_host, pen_take, stroke } from './whiteboard_board'

test.use({ trace: 'off' })

const camera = async (page: Page) =>
  (await canvas_editor(page)).evaluate((editor) => JSON.stringify(editor.getCamera()))

test('Home and saved links open one editable app with canonical addresses', async ({ page }) => {
  await board_host(async ({ origin, session }) => {
    for (const suffix of ['', 'draw']) {
      await page.goto(origin + '/' + suffix)
      await expect(page.getByRole('main', { name: 'Home' })).toBeVisible()
      await expect(page).toHaveURL(origin + '/')
      await expect(page.locator(`a[href="/s/${session}"]`).first()).toBeVisible()
    }
    const board = origin + '/s/' + session
    await page.goto(board + '/draw?keep=1#here')
    await expect(page).toHaveURL(board + '?keep=1#here')
    await pen_take(page)
    await expect(page.locator('.board--stage')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Recenter board' })).toHaveCount(0)
    await page.reload()
    await pen_take(page)
    expect(await (await canvas_editor(page)).evaluate((editor) => editor.getIsReadonly())).toBe(false)
  })
})

test('desktop and iPad exchange ink without moving each other’s camera', async ({ browser }) => {
  await board_linked(browser, async ({ stage: mac, ipad, root, bound, session, origin }) => {
    const ink = (page: Page) => page.locator('.surface [data-shape-type="draw"]')
    await pen_take(mac)
    await stroke(mac, { x: 420, y: 310 }, { x: 80, y: 60 })
    await expect(ink(ipad)).toHaveCount(1)
    await stroke(ipad, { x: 490, y: 470 }, { x: 30, y: 30 })
    await expect(ink(mac)).toHaveCount(2)
    const here = await camera(mac)
    const there = await camera(ipad)
    const id = marker_write(root, bound, 'Far edge', 6000)
    const marker = mac.locator(`.surface [data-shape-id="${id}"]`)
    await expect(marker).toHaveCount(1)
    // The exported image covers the document regardless of the viewport.
    const picture = await mac.request.get(origin + '/api/drawing.png?session=' + session)
    expect(picture.headers()['content-type']).toBe('image/png')
    expect(await camera(mac)).toBe(here)
    await fit_drawing(mac)
    await expect_framed(marker)
    await camera_rested(mac)
    expect(await camera(mac)).not.toBe(here)
    expect(await camera(ipad)).toBe(there)
  })
})
