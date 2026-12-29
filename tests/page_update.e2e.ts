import type { Request } from '@playwright/test'
import { expect, test, type Page } from './journey'
import { board_linked, ipad_landscape } from './whiteboard_board'
import { layout_faults, settled } from './layout_faults'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }
const update = (page: Page) => page.getByRole('button', { name: 'Update', exact: true })

async function shot(page: Page, name: string) {
  await settled(page)
  expect.soft(await layout_faults(page), name).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

async function newer_give(page: Page) {
  await page.route((url) => url.pathname === '/', async (route) => {
    if (route.request().isNavigationRequest()) return route.fallback()
    const answer = await route.fetch()
    const body = (await answer.text()).replace('name="yink-files" content="', '$&/assets/new.js ')
    await route.fulfill({ response: answer, body })
  })
}

async function opened(page: Page, url: string) {
  await page.goto('about:blank')
  const heard = page.waitForResponse((one) => one.url().endsWith('/api/features'))
  await page.goto(url)
  await heard
  await settled(page)
  await page.mouse.click(600, 400)
}

async function asked(page: Page) {
  const answer = page.waitForResponse((one) => asks(one.request()))
  await page.clock.fastForward(125_000)
  await answer
}

const asks = (request: Request) =>
  new URL(request.url()).pathname === '/' && !request.isNavigationRequest()

function stands(page: Page) {
  return page.locator('.rail').evaluate((rail) => {
    const top = (one: Element) => Math.round(one.getBoundingClientRect().top)
    return [...rail.querySelectorAll('.rail__item, .rail__place')].map(top)
  })
}

test('Update shows in the list of boards alone, and a press loads the newer page', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad: page, cli }) => {
    const board = page.url()
    const home = new URL('/', board).href
    const list = page.getByRole('complementary', { name: 'Boards' })
    let count = 0
    page.on('request', (request) => (count += asks(request) ? 1 : 0))
    await page.setViewportSize(ipad_landscape)
    await page.clock.install()
    await newer_give(page)

    await opened(page, home)
    const before = await stands(page)
    expect(before.length).toBeGreaterThan(2)
    await page.clock.fastForward(125_000)
    await expect(update(page)).toHaveCount(0)
    expect(count).toBe(0)

    expect(cli('feature-on', '--name', 'page_update')).toMatchObject({ code: 'feature_on' })
    await opened(page, board)
    await asked(page)
    await settled(page)
    await expect(update(page)).toHaveCount(0)
    await shot(page, '1-board-ipad')
    await page.getByRole('button', { name: 'Menu' }).click()
    await page.getByRole('button', { name: 'Boards', exact: true }).click()
    await expect(list.getByRole('button', { name: 'Update', exact: true })).toBeVisible()
    await shot(page, '2-list-over-board')

    await page.setViewportSize(phone)
    await opened(page, home)
    await asked(page)
    await settled(page)
    await expect(update(page)).toHaveCount(0)
    await shot(page, '3-home-phone')
    await page.getByRole('button', { name: /^Boards/ }).click()
    await expect(list.getByRole('button', { name: 'Update', exact: true })).toBeVisible()
    await shot(page, '4-list-phone')

    await page.setViewportSize(ipad_landscape)
    await opened(page, home)
    await asked(page)
    await expect(update(page)).toHaveCount(1)
    await shot(page, '5-home-ipad')
    expect(await stands(page)).toEqual(before)

    await page.unrouteAll({ behavior: 'wait' })
    const loaded = page.waitForEvent('load')
    await update(page).click()
    await loaded
    await opened(page, home)
    await asked(page)
    await expect(update(page)).toHaveCount(0)
  })
})
