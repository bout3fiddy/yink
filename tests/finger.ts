// A finger on a control, as the browser feels one: down at its middle, still, and up again.
// Playwright's own tap is down and up at once, and its mouse is no finger.

import { expect, type Locator, type Page } from '@playwright/test'

export async function finger_hold(page: Page, control: Locator, held_ms: number, end = 'touchEnd') {
  const box = (await control.boundingBox())!
  await finger_at(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, held_ms, end)
}

// A finger's tap on the paper at a point.
export const finger_tap = (page: Page, at: { x: number; y: number }) => finger_at(page, at, 60)

async function finger_at(
  page: Page,
  point: { x: number; y: number },
  held_ms: number,
  end = 'touchEnd',
) {
  const at = { ...point, id: 1 }
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)

  try {
    await touch('touchStart', [at])
    await page.waitForTimeout(held_ms)
    await touch(end, [])
  } finally {
    await cdp.detach()
  }
}

// A finger held on a control, slid across by `dx` and lifted there.
export async function finger_slide(page: Page, control: Locator, held_ms: number, dx: number) {
  const box = (await control.boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)

  try {
    await touch('touchStart', [at])
    await page.waitForTimeout(held_ms)
    for (let step = 1; step <= 6; step++) {
      await touch('touchMove', [{ ...at, x: at.x + (dx * step) / 6 }])
      await page.waitForTimeout(16)
    }
    await touch('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// A finger that comes down at one point and lifts at another, near enough to be a tap.
export async function finger_drift(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)

  try {
    await touch('touchStart', [{ ...from, id: 1 }])
    await page.waitForTimeout(40)
    await touch('touchMove', [{ ...to, id: 1 }])
    await page.waitForTimeout(40)
    await touch('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// A finger drawn straight up (`dy` < 0) or down from a point, a few px at a time, about as fast
// as a quick swipe, and lifted where it ends.
export async function finger_draw(page: Page, from: { x: number; y: number }, dy: number) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
  const steps = 12

  try {
    await touch('touchStart', [{ ...from, id: 1 }])

    for (let step = 1; step <= steps; step++) {
      await touch('touchMove', [{ x: from.x, y: from.y + (dy * step) / steps, id: 1 }])
      await page.waitForTimeout(16)
    }

    await touch('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// An iPad that has met its Pencil: a finger beside the pen draws nothing, and holding nothing it
// runs the drawings (`src/client/finger.ts`). For a context's or a page's init script.
export const pencil_owned = () => localStorage.setItem('tldraw-sync.pencil', 'yes')

// Chromium sometimes sends both pointer events after a drag but omits the
// compatibility click. Reproduce it for each control that follows a drag.
// Deliver a real touch to the button before lifting, and count every click.
export async function finger_after_drag(page: Page, control: Locator) {
  await expect(control).toBeEnabled()
  const box = (await control.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  expect(await control.evaluate((button, { x, y }) =>
    document.elementFromPoint(x, y)?.closest('button') === button, point)).toBe(true)
  const events = await control.evaluateHandle((button) => {
    const seen: string[] = []
    button.addEventListener('touchend', (event) => event.preventDefault(), {
      once: true, passive: false,
    })
    for (const name of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
      button.addEventListener(name, () => seen.push(name))
    }
    return seen
  })
  const client = await page.context().newCDPSession(page)
  try {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.waitForFunction((seen) => seen.length > 0, events, { timeout: 5000 })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => events.jsonValue()).toEqual(['pointerdown', 'pointerup', 'click'])
  } finally {
    await client.detach()
    await events.dispose()
  }
}
