// The pen's top left is one stone, Menu and Home, until Menu is pressed: then it is a strip of
// Boards, Home, the board's name and the drawing's views and pages. A journey that acts on any of
// those but Home on the pen opens the strip first. On the stage, which keeps its row, this does
// nothing.

import { expect, type Page } from '@playwright/test'

export const strip_menu = (page: Page) => page.getByRole('button', { name: 'Menu', exact: true })

export async function strip_open(page: Page) {
  const boards = page.getByRole('button', { name: 'Boards', exact: true })

  // A row going back under its stone, after a press on the canvas, folds once it is there.
  await strip_rested(page)
  await expect(strip_menu(page).or(boards)).toBeVisible()

  if (await strip_menu(page).isVisible()) await strip_menu(page).click()

  await expect(boards).toBeVisible()

  // It comes out sideways: what is measured next is measured where it comes to rest.
  await strip_rested(page)
}

async function strip_rested(page: Page) {
  const row = page.locator('.headline')
  await expect.poll(() => row.evaluate(async (one) => {
    await Promise.allSettled(one.getAnimations().map((motion) => motion.finished))
    return one.isConnected && one.getAnimations().length === 0
  })).toBe(true)
}

// The board's home, from the board's name in the open strip; its pages, in folders, are given.
export async function board_home_open(page: Page) {
  await strip_open(page)
  const name = page.locator('button.title__board')
  if ((await name.getAttribute('aria-expanded')) !== 'true') await name.click()
  await expect(page.locator('.board-home')).toBeVisible()
  return page.getByRole('navigation', { name: 'Pages' })
}

// A page turned to by hand from the board's home, by the start of its name.
export async function page_turn(page: Page, name: RegExp) {
  const tree = await board_home_open(page)
  await tree.getByRole('button', { name }).click()
  await expect(page.locator('.board-home')).toHaveCount(0)
}
