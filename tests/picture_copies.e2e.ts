// A picture on the board reaches a page no wider than the page draws it. Sent whole, a board of
// screenshots cost an iPad hundreds of megabytes of graphics memory, and its canvas went blank,
// the instruments with it, until a reload. Run in the iPad's own engine as well as Chromium.

import { expect, test, type Page, type Response } from './journey'
import { png_decode } from '../src/server/png_scale'
import { path_picture } from '../src/shared/board_picture'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { screen_quarters } from './picture_file'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const picture = { width: 2880, height: 1800 }

// WebKit can stall for a second even copying four pixels to a fresh canvas.
// Check the decoded dimensions in the actual page. Read the same four pixels
// from that image's response on the runner, without requesting another copy.
async function watch_pictures(page: Page) {
  // Match a reported frame gap to the request, decode or zoom that was
  // happening at the time. Never log the picture address or the board id.
  const origin = await page.evaluate(() => performance.timeOrigin)
  const stamp = () => Math.round(Date.now() - origin)
  console.log('Picture fixture starts at', stamp())
  const served = new Map<string, Response>()
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === path_picture && response.ok()) {
      served.set(response.url(), response)
      const width = new URL(response.url()).searchParams.get('w') ?? 'original'
      console.log('Picture response', width, 'at', stamp())
    }
  })
  const images = page.locator('.tl-shape[data-shape-type="image"] img')
  return async () => {
    const shown = await images.evaluateAll((elements) => elements.map((element) => {
      const image = element as HTMLImageElement
      const { naturalWidth: width, naturalHeight: height } = image
      if (!image.complete || width === 0) return null
      return { src: image.currentSrc || image.src, width, height }
    }))
    return Promise.all(shown.map(async (image) => {
      if (!image) return 'loading'
      const { src, width, height } = image
      const response = served.get(src)
      if (!response) return 'missing picture response'
      const picture = png_decode(await response.body())
      if (!picture || picture.width !== width || picture.height !== height) {
        throw new Error('The board and browser disagree on the picture size')
      }
      const at = (x: number, y: number) => {
        const offset = (Math.floor(y * height) * width + Math.floor(x * width)) * 4
        const r = picture.rgba[offset]!
        const b = picture.rgba[offset + 2]!
        return r > 180 && b < 90 ? 'red' : b > 160 && r < 90 ? 'blue' : 'paper'
      }
      const corners = [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)]
      return { asked: new URL(src).searchParams.get('w'), width, corners }
    }))
  }
}

// Brings the view to the picture, drawn `drawn_px` wide on the screen, once the picture the
// host placed has reached the page.
async function drawn_at(page: Page, drawn_px: number) {
  const editor = await canvas_editor(page)
  await expect.poll(() => editor.evaluate((editor) => editor.getCurrentPageShapes().length)).toBe(1)
  await editor.evaluate((editor, drawn_px) => {
    const [shape] = editor.getCurrentPageShapes()
    const bounds = editor.getShapePageBounds(shape!)!
    const zoom = drawn_px / bounds.w
    editor.setCamera({ x: 40 / zoom - bounds.x, y: 40 / zoom - bounds.y, z: zoom })
    return Math.round(performance.now())
  }, drawn_px).then((at) => console.log('Picture zoom', drawn_px, 'at', at))
}

test('a picture is fetched at the width it is drawn, and sharper as the view comes closer', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    const loaded = await watch_pictures(ipad)
    const masks = await ipad.evaluateHandle(() => {
      const read = { count: 0 }
      const context = Object.getPrototypeOf(new OffscreenCanvas(1, 1).getContext('2d'))
      const original = context.getImageData
      context.getImageData = function (...args: number[]) {
        if (this.canvas.width === 256 && this.canvas.height === 160) read.count++
        return original.apply(this, args)
      }
      return read
    })
    const design = path.join(root, 'design.png')
    fs.writeFileSync(design, screen_quarters(picture.width, picture.height, true))
    const reads: string[] = []
    ipad.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === path_picture) reads.push(url.searchParams.get('w') ?? 'original')
    })
    const kept = bound('picture', '--file', design)
    expect(kept).toMatchObject({ code: 'picture_kept', ...picture })
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(root, 'place.json')
    const adds = [{ ...kept.shape, x: 0, y: 0 }]
    const placed = { base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(placed))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')
    const scale = await ipad.evaluate(() => devicePixelRatio)
    const quarters = ['red', 'paper', 'paper', 'blue']

    // Far out, a picture drawn 150 pixels wide is a copy 256 of the screen's pixels wide, or
    // 512 on a screen of twice the density, and still the same picture.
    await drawn_at(ipad, 150)
    const small = String(2 ** Math.ceil(Math.log2(150 * scale)))
    await expect
      .poll(loaded)
      .toEqual([{ asked: small, width: Number(small), corners: quarters }])

    // The alpha mask lets a tap pass through the clear middle. It must not
    // need a second download of the original before the first zoom.
    const editor = await canvas_editor(ipad)
    await expect.poll(() => editor.evaluate((editor) => {
      const [shape] = editor.getCurrentPageShapes()
      const box = editor.getShapePageBounds(shape!)!
      const at = (part: number) => editor.isPointInShape(shape!, {
        x: box.x + box.w * part, y: box.y + box.h * part,
      })
      return [at(0.25), at(0.5), at(0.75)]
    })).toEqual([true, false, true])
    expect(new Set(reads).size).toBe(reads.length)
    expect(await masks.jsonValue()).toEqual({ count: 0 })
    await masks.dispose()

    // Closer, the page asks again once the zoom settles, for a copy as wide as is drawn.
    await drawn_at(ipad, 900)
    const closer = 2 ** Math.ceil(Math.log2(900 * scale))
    const wanted = closer < picture.width ? String(closer) : null
    const width = closer < picture.width ? closer : picture.width
    await expect.poll(loaded).toEqual([{ asked: wanted, width, corners: quarters }])

    // At its own size or larger, the picture itself.
    await drawn_at(ipad, picture.width)
    await expect
      .poll(loaded)
      .toEqual([{ asked: null, width: picture.width, corners: quarters }])
  })
})
