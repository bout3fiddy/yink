// The screen's own pixels, for journeys that have to judge what was painted and not only what
// was laid out. Decode in the runner. Shipping RGBA back from a CPU-throttled canvas took
// a second per screenshot, freezing the surface while we measured its responsiveness.

import { expect, type Page } from '@playwright/test'
import { png_decode } from '../src/server/png_scale'

export type Box = { left: number; top: number; right: number; bottom: number }
export type Pixels = { width: number; height: number; data: Buffer; png: Buffer }

// What a region holds: how many of its pixels are at least as dark as asked, the box those
// dark pixels span, and the lightest and darkest light in it. Light is luminance, 0 to 255.
export type Ink = {
  pixels_count: number
  dark_count: number
  dark_width: number
  dark_height: number
  light_min: number
  light_max: number
}

// One screenshot is bounded like every other wait in these journeys.
export async function pixels_read(
  page: Page,
  timeout_ms: number,
  clip?: { x: number; y: number; width: number; height: number },
): Promise<Pixels> {
  const png = await page.screenshot({
    scale: 'css',
    animations: 'disabled',
    timeout: timeout_ms,
    clip,
  })
  const decoded = png_decode(new Uint8Array(png))
  if (!decoded) throw new Error('Unreadable screenshot')
  const data = Buffer.from(decoded.rgba)
  expect(data.length).toBe(decoded.width * decoded.height * 4)
  const size = clip ?? page.viewportSize()!
  expect(decoded.width).toBe(size.width)
  expect(decoded.height).toBe(size.height)
  return { width: decoded.width, height: decoded.height, data, png }
}

export function light_at(pixels: Pixels, x: number, y: number): number {
  const px = Math.floor(x)
  const py = Math.floor(y)

  if (px < 0 || py < 0 || px >= pixels.width || py >= pixels.height) {
    throw new Error(`Pixel (${px}, ${py}) is outside the screenshot`)
  }

  const index = (py * pixels.width + px) * 4
  const [r, g, b] = [0, 1, 2].map((channel) => pixels.data[index + channel] as number)
  return 0.299 * (r as number) + 0.587 * (g as number) + 0.114 * (b as number)
}

// Every whole pixel inside the box is judged once. A pixel is dark at or under `dark_max`.
export function ink_in(pixels: Pixels, box: Box, dark_max: number): Ink {
  const found = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  const ink = { pixels_count: 0, dark_count: 0, light_min: 255, light_max: 0 }

  for (let y = Math.ceil(box.top); y < Math.floor(box.bottom); y += 1) {
    for (let x = Math.ceil(box.left); x < Math.floor(box.right); x += 1) {
      const light = light_at(pixels, x, y)
      ink.pixels_count += 1
      ink.light_min = Math.min(ink.light_min, light)
      ink.light_max = Math.max(ink.light_max, light)

      if (light > dark_max) continue

      ink.dark_count += 1
      found.left = Math.min(found.left, x)
      found.right = Math.max(found.right, x + 1)
      found.top = Math.min(found.top, y)
      found.bottom = Math.max(found.bottom, y + 1)
    }
  }

  const some = ink.dark_count > 0
  return {
    ...ink,
    dark_width: some ? found.right - found.left : 0,
    dark_height: some ? found.bottom - found.top : 0,
  }
}

// The box drawn in by `px` on every side, or out when `px` is negative.
export function inset(box: Box, px: number): Box {
  return {
    left: box.left + px,
    top: box.top + px,
    right: box.right - px,
    bottom: box.bottom - px,
  }
}

// How far a screen that does not change is painted differently from one screenshot to the next:
// the most any pixel's light moved across `count` of them. Rounding moves a pixel by a level.
export async function paint_drift(page: Page, count: number, timeout_ms: number): Promise<number> {
  expect(count).toBeGreaterThan(1)
  const first = await pixels_read(page, timeout_ms)
  let drift = 0

  for (let shot = 1; shot < count; shot += 1) {
    const next = await pixels_read(page, timeout_ms)

    for (let y = 0; y < first.height; y += 1) {
      for (let x = 0; x < first.width; x += 1) {
        drift = Math.max(drift, Math.abs(light_at(next, x, y) - light_at(first, x, y)))
      }
    }
  }

  return drift
}
