import { expect, type Locator, type Page } from '@playwright/test'

export async function rail_slide(
  page: Page,
  held: Locator,
  way: 1 | -1,
  latched: Locator,
): Promise<boolean> {
  await held.hover()
  const box = await held.boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + 30
  let y = box!.y + box!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(1)

  const nav = page.getByRole('navigation', { name: 'All boards' })
  const glide_seen = () =>
    nav.evaluate((element) => {
      const glides = (motion: Animation) =>
        (motion.effect as KeyframeEffect).getKeyframes().some((frame) => frame.translate)
      return element.getAnimations({ subtree: true }).some(glides)
    })
  let gliding = false

  for (let step = 0; step < 150 && !(await latched.isVisible()); step += 1) {
    y += way * 4
    await page.mouse.move(x, y)
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    gliding ||= await glide_seen()
  }

  await expect(latched).toBeVisible()
  gliding ||= await glide_seen()
  await page.mouse.up()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(0)
  return gliding
}

export async function rail_hold(page: Page, held: Locator): Promise<void> {
  await held.hover()
  await page.mouse.down()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(1)
  await page.mouse.up()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(0)
}
