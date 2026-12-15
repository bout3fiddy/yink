// A picture on the board reaches a page no wider than the page draws it. Sent whole, a board of
// screenshots cost an iPad hundreds of megabytes of graphics memory, and its canvas went blank,
// the instruments with it, until a reload. Run in the iPad's own engine as well as Chromium.

import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { screen_quarters } from './picture_file'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const picture = { width: 2880, height: 1800 }

// The pictures the page has, once each has loaded: the width it asked for, the width it was
// given, and which colour lies in each quarter. While a sharper copy loads, the one before it
// stays shown, and both are here.
async function loaded(page: Page) {
  const images = page.locator('.tl-shape[data-shape-type="image"] img')
  return images.evaluateAll((elements) =>
    elements.map((element) => {
      const image = element as HTMLImageElement
      const { naturalWidth: width, naturalHeight: height } = image

      if (!image.complete || width === 0) return 'loading'

      // Copy the same four source pixels without allocating and reading
      // back a 20 MB canvas on the screen whose responsiveness we measure.
      const canvas = document.createElement('canvas')
      canvas.width = 4
      canvas.height = 1
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      for (let index = 0; index < 4; index++) {
        const left = Math.floor((index % 2 === 0 ? 0.25 : 0.75) * width)
        const top = Math.floor((index < 2 ? 0.25 : 0.75) * height)
        context.drawImage(image, left, top, 1, 1, index, 0, 1, 1)
      }
      const pixels = context.getImageData(0, 0, 4, 1).data
      const corners = [0, 4, 8, 12].map((offset) => {
        const r = pixels[offset]!
        const b = pixels[offset + 2]!
        return r > 180 && b < 90 ? 'red' : b > 160 && r < 90 ? 'blue' : 'paper'
      })
      return {
        asked: new URL(image.src).searchParams.get('w'),
        width,
        corners,
      }
    }),
  )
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
  }, drawn_px)
}

test('a picture is fetched at the width it is drawn, and sharper as the view comes closer', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    const design = path.join(root, 'design.png')
    fs.writeFileSync(design, screen_quarters(picture.width, picture.height))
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
      .poll(() => loaded(ipad))
      .toEqual([{ asked: small, width: Number(small), corners: quarters }])

    // Closer, the page asks again once the zoom settles, for a copy as wide as is drawn.
    await drawn_at(ipad, 900)
    const closer = 2 ** Math.ceil(Math.log2(900 * scale))
    const wanted = closer < picture.width ? String(closer) : null
    const width = closer < picture.width ? closer : picture.width
    await expect.poll(() => loaded(ipad)).toEqual([{ asked: wanted, width, corners: quarters }])

    // At its own size or larger, the picture itself.
    await drawn_at(ipad, picture.width)
    await expect
      .poll(() => loaded(ipad))
      .toEqual([{ asked: null, width: picture.width, corners: quarters }])
  })
})
