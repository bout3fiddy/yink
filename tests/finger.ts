import { expect, type Locator, type Page } from '@playwright/test'

export async function finger_hold(page: Page, control: Locator, held_ms: number, end = 'touchEnd') {
  const box = (await control.boundingBox())!
  await finger_at(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, held_ms, end)
}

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

export const pencil_owned = () => localStorage.setItem('tldraw-sync.pencil', 'yes')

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
