// Small, isolated checks at the browser boundary. The full journeys in faults.e2e.ts
// separately exercise the wire, recording, and a real restart.
import { expect, test, type Locator, type Page } from './journey'
import { titles } from './fixtures/component_data'
import { component_bundle, mount } from './fixtures/component_mount'
import { settled } from './layout_faults'

test.use({ viewport: { width: 393, height: 659 }, hasTouch: true, isMobile: true })
let files: Awaited<ReturnType<typeof component_bundle>>
test.beforeAll(async () => { files = await component_bundle() })
test.afterAll(async () => { await files?.close() })
test.afterEach(async ({ page }) => { expect(await page.pageErrors()).toEqual([]) })

// A locator tap would scroll a clipped control into view. Test where it actually stands.
async function target(button: Locator) {
  await expect(button).toBeEnabled()
  await expect(button).toBeInViewport({ ratio: 1 })
  return button.evaluate((one) => {
    const box = one.getBoundingClientRect()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (!one.contains(document.elementFromPoint(x, y))) throw Error('Covered: ' + one.outerHTML)
    return { x, y }
  })
}

async function press(page: Page, button: Locator) {
  const { x, y } = await target(button)
  await page.touchscreen.tap(x, y)
}

const card = (page: Page) => page.getByRole('button', { name: /^Mark the pier/ })
const line = (page: Page, title: string) =>
  page.getByRole('button', { name: new RegExp('^' + title) })
const panel = (page: Page) => page.getByRole('group', { name: titles[1], exact: true })

test('Home opens the pressed line when another moves under the finger', async ({ page }) => {
  await mount(page, files, 'home')
  const point = await target(card(page))
  const down = {
    clientX: point.x, clientY: point.y, pointerType: 'touch', pointerId: 7,
    isPrimary: true, bubbles: true,
  }
  await page.evaluate((event) => {
    const one = document.elementFromPoint(event.clientX, event.clientY)!
    one.dispatchEvent(new PointerEvent('pointerdown', event))
  }, down)
  // An update from elsewhere removes the first line without moving the finger.
  await page.evaluate((title) => {
    (window as unknown as { checked_elsewhere: (title: string) => void }).checked_elsewhere(title)
  }, titles[0])
  await expect(line(page, titles[0])).toHaveCount(0)
  // The lines move up to their places, and the next comes to rest under the finger.
  await settled(page)
  const below = page.getByRole('button', { name: /^Measure the tide/ })
  expect(await below.evaluate((one, p) => one.contains(document.elementFromPoint(p.x, p.y)),
    point)).toBe(true)
  // WebKit can deliver the click to the element at lift, even if it wasn't at the press.
  await page.evaluate((event) => {
    const next = document.elementFromPoint(event.clientX, event.clientY)!
    next.dispatchEvent(new PointerEvent('pointerup', event))
    next.dispatchEvent(new MouseEvent('click', { ...event, detail: 1 }))
  }, down)
  await expect(panel(page)).toBeVisible()
  await panel(page).getByRole('button', { name: 'Close' }).tap()
  await expect(panel(page)).toHaveCount(0)
  // Read, the answers fold into the line of those opened. A plain tap after opens what it lands
  // on, not the line pressed before.
  const opened = page.getByRole('button', { name: /you have opened/ })
  await press(page, opened)
  await expect(opened).toHaveAttribute('aria-expanded', 'true')
  await expect(panel(page)).toHaveCount(0)
  await settled(page)
  await press(page, line(page, titles[2]))
  await expect(page.getByRole('group', { name: titles[2], exact: true })).toBeVisible()
})

// Pulled past half and held still: what it lifts with is no flick, so the line springs home.
test('Home keeps a line pulled halfway and held still before it lifts', async ({ page }) => {
  await mount(page, files, 'home')
  const { x, y } = await target(card(page))
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y)
  // Past flick_rest_ms (80 ms): the lift is a stopped hand, not a flick.
  await page.waitForTimeout(200)
  await page.mouse.up()
  await expect
    .poll(() =>
      card(page)
        .locator('..')
        .evaluate((el) => getComputedStyle(el).transform),
    )
    .toBe('none')
  await expect(card(page)).toHaveCount(1)
})

test('Home lets a finger remove an unconfirmed recording and resume typing', async ({ page }) => {
  await mount(page, files, 'waiting')
  await press(page, card(page))
  const sheet = panel(page)
  const waiting = sheet.getByRole('list', { name: 'Waiting to be sent' })
  await expect(waiting).toContainText('Not confirmed')
  await sheet.evaluate(async (one) => {
    await Promise.all(one.getAnimations().map((motion) => motion.finished))
  })
  await target(waiting.getByRole('button', { name: 'Send again' }))
  await target(waiting.getByRole('button', { name: 'Discard' }))
  const remove = sheet.getByRole('button', { name: 'Remove voice message' })
  await press(page, remove)
  await expect(remove).toHaveCount(0)
  await expect(waiting).toHaveCount(0)
  await sheet.getByRole('textbox').fill('Move the marker north')
  await target(sheet.getByRole('button', { name: 'Send', exact: true }))
})

test('ending an agent keeps the newest answer clear of the carry bar', async ({ page }) => {
  await mount(page, files, 'chat')
  const last = page.locator('.chat__answer').last()
  await expect(last).toContainText(titles[2])
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.locator('.chat__switch').press('Shift+F10')
  const end = page.getByRole('button', { name: 'End Pip' })
  await expect(end).toBeVisible()
  // On a phone the question rises from the foot: it is pressed once it stands.
  await settled(page)
  // Read the layout at the instant React removes the composer. The intermediate
  // space can clamp scrollTop, without a resize once the replacement goes in.
  const positions = await page.locator('.chat__composer').evaluateHandle((one) => {
    const thread = document.querySelector('.chat__scroll')!
    const top = { before: thread.scrollTop, during: -1 }
    customElements.define('measure-thread', class extends HTMLElement {
      disconnectedCallback() { top.during = thread.scrollTop }
    })
    one.append(document.createElement('measure-thread'))
    return top
  })
  await end.tap()
  const add = page.getByRole('button', { name: 'Add an agent' })
  await expect(add).toBeVisible()
  const top = await positions.jsonValue()
  expect(top.before).toBeGreaterThan(0)
  expect(top.during).toBe(0)
  await expect(last).toBeInViewport({ ratio: 1 })
  const words = (await last.boundingBox())!
  const bar = (await page.getByRole('group', { name: 'Carry this chat on' }).boundingBox())!
  expect(words.y + words.height).toBeLessThanOrEqual(bar.y)
  await expect(page.getByRole('button', { name: /newest message$/ })).toHaveCount(0)
  await press(page, add)
  await expect(page.getByRole('button', { name: 'Add Claude' })).toBeVisible()
})
