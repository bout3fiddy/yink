import { expect, test, type Page } from './journey'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { png_decode } from '../src/server/png_scale'
import { crop_bytes_max } from '../src/shared/chat_crop'
import { screen_noise, screen_quarters } from './picture_file'
import {
  chat_open,
  field,
  field_holds,
  mine,
  selection_button,
  send_button,
} from './whiteboard_board'

test.use({ trace: 'off' })

const screenshot = { width: 2360, height: 1640 }
const fitted = { width: 1228, height: 853 }

async function choose(page: Page, name: string, bytes: Buffer, from_menu: boolean) {
  const chooser = page.waitForEvent('filechooser')
  await selection_button(page).click()

  if (from_menu) await page.getByRole('menuitem', { name: /Add a picture/ }).click()

  await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: bytes })
}

async function watch_pictures(page: Page) {
  const watch = await page.evaluateHandle(() => {
    const start = performance.now()
    const original = window.createImageBitmap
    const draw = CanvasRenderingContext2D.prototype.drawImage
    let paints = 0
    let decodes = 0
    let gap = 0
    let at = start
    let frame = requestAnimationFrame(function tick() {
      const now = performance.now()
      gap = Math.max(gap, now - at)
      at = now
      frame = requestAnimationFrame(tick)
    })
    window.createImageBitmap = new Proxy(original, {
      apply(target, self, args) {
        if (args[0] instanceof Blob) decodes++
        return Reflect.apply(target, self, args)
      },
    })
    CanvasRenderingContext2D.prototype.drawImage = new Proxy(draw, {
      apply(target, self, args) {
        if (args[0] instanceof ImageBitmap) paints++
        return Reflect.apply(target, self, args)
      },
    })
    return () => {
      cancelAnimationFrame(frame)
      CanvasRenderingContext2D.prototype.drawImage = draw
      window.createImageBitmap = original
      const total_ms = Math.round(performance.now() - start)
      return { paints, decodes, gap_ms: Math.round(gap), total_ms }
    }
  })
  return async () => {
    const sample = await watch.evaluate((read) => read())
    await watch.dispose()
    console.log('Attached pictures', JSON.stringify(sample))
    expect(sample).toMatchObject({ paints: 0, decodes: 0 })
  }
}

function quarters(png: Uint8Array) {
  const image = png_decode(png)
  if (!image) throw Error('Expected the saved picture to be a PNG')
  const { width, height, rgba } = image
  const at = (x: number, y: number) => {
    const i = 4 * (Math.round(height * y) * width + Math.round(width * x))
    const r = rgba[i]!
    const b = rgba[i + 2]!
    return r > 180 && b < 90 ? 'red' : b > 160 && r < 90 ? 'blue' : 'paper'
  }
  return {
    width,
    height,
    corners: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)],
  }
}

test('a screenshot attached on the iPad reaches the agent whole, fitted and exact', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound, file }) => {
    await chat_open(ipad)
    await field(ipad).fill('What is wrong on this screen?')
    await selection_button(ipad).click()
    await expect(ipad.getByRole('menuitem', { name: /Add a picture/ })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('menu.png') })
    await selection_button(ipad).click()
    const finish = await watch_pictures(ipad)
    await choose(ipad, 'IMG_0042.PNG', screen_quarters(screenshot.width, screenshot.height), true)
    const thumb = ipad.locator('.chat__take--picture img').first()
    await expect(thumb).toBeVisible()
    const label = `Inspect attachment: Picture, ${fitted.width} × ${fitted.height}`
    await expect(selection_button(ipad)).toHaveAccessibleName(label)
    await finish()

    await selection_button(ipad).click()
    await ipad.screenshot({ path: test.info().outputPath('inspect.png') })
    await ipad.keyboard.press('Escape')

    await field_holds(field(ipad), 'What is wrong on this screen?')
    expect(bound('poll').events).toEqual([])

    const url = await thumb.getAttribute('src')
    await ipad.reload()
    await expect(thumb).toHaveAttribute('src', url!)

    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    await expect(selection_button(ipad)).toHaveAccessibleName('Add attachment')
    const sent = mine(ipad, 'What is wrong on this screen?')
    const shown = sent.getByRole('button', { name: 'Open picture' })
    await expect(shown).toBeVisible()
    await expect(sent).toHaveAttribute('data-local', 'false')
    await expect(sent.locator('.chat__slip')).toBeVisible()
    const layout = await shown.evaluate((button) => {
      const tile = button.getBoundingClientRect()
      const words = button.closest('.chat__mine')!.querySelector('.chat__slip')!
      return { width: tile.width, bottom: tile.bottom, top: words.getBoundingClientRect().top }
    })
    expect(layout.width).toBeGreaterThan(200)
    expect(layout.bottom).toBeLessThanOrEqual(layout.top)
    await ipad.screenshot({ path: test.info().outputPath('sent.png') })
    await shown.click()
    const viewer = ipad.getByRole('dialog', { name: 'Pictures' })
    const whole = viewer.locator('img')
    await expect(whole).toBeVisible()
    await expect(whole).toHaveAttribute('src', /^blob:/)
    await expect
      .poll(() => whole.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(fitted.width)
    await ipad.screenshot({ path: test.info().outputPath('opened.png') })
    await ipad.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    await expect(field(ipad)).toBeVisible()

    const [event] = bound('poll').events
    expect(event).toMatchObject({ include_sketch: false, crop: fitted })
    expect(event.crop.bytes).toBeLessThanOrEqual(crop_bytes_max)
    expect(event.selection).toBeUndefined()
    const out = path.join(path.dirname(file), 'screenshot.png')
    const saved = bound('crop', '--event', event.id, '--out', out)
    expect(saved).toMatchObject({ status: 'success', sha256: event.crop.sha256 })
    const png = fs.readFileSync(out)
    expect(createHash('sha256').update(png).digest('hex')).toBe(event.crop.sha256)
    expect(`data:image/png;base64,${png.toString('base64')}`).toBe(url)
    expect(quarters(png)).toEqual({
      ...fitted,
      corners: ['red', 'paper', 'paper', 'blue'],
    })

    expect(JSON.stringify(event)).not.toContain('IMG_0042')
  })
})

test('a picture too detailed for its bytes is made smaller, and a file that is none is refused', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad, bound }) => {
    await chat_open(ipad)
    const finish = await watch_pictures(ipad)
    await choose(ipad, 'noise.png', screen_noise(1400, 1000), true)
    const button = selection_button(ipad)
    await expect(ipad.locator('.chat__take--picture img')).toBeVisible({ timeout: 20_000 })
    const name = (await button.getAttribute('aria-label'))!
    const [, width, height] = /Picture, (\d+) × (\d+)$/.exec(name)!.map(Number)
    expect(width! < 1400 && height! < 1000).toBe(true)
    expect(Math.abs(width! / height! - 1.4)).toBeLessThan(0.01)
    await send_button(ipad).click()
    await expect(button).toHaveAccessibleName('Add attachment')
    const [event] = bound('poll').events
    expect(event.crop).toMatchObject({ width, height })
    expect(event.crop.bytes).toBeLessThanOrEqual(crop_bytes_max)
    await finish()

    await choose(ipad, 'broken.png', Buffer.from('not a picture at all'), true)
    await expect(ipad.getByRole('alert')).toHaveText('Cannot read this picture. Choose another.')
    await expect(button).toHaveAccessibleName('Add attachment')
    await ipad.keyboard.press('Escape')
    await expect(ipad.getByRole('menu')).toHaveCount(0)
  })
})

test('a picture is pasted into the field, and attached from the Mac’s chat', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ ipad, stage, bound }) => {
    await chat_open(ipad)
    if (browser.browserType().name() === 'chromium') {
      await ipad.evaluate(() => {
        Object.defineProperty(window, 'OffscreenCanvas', { value: undefined, configurable: true })
      })
    }
    await field(ipad).fill('Pasted.')
    const bytes = screen_quarters(400, 300).toString('base64')
    await field(ipad).evaluate((element, base64) => {
      const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'cells.png', { type: 'image/png' }))
      transfer.setData('text/plain', 'A1\tB1')
      const paste = new ClipboardEvent('paste', {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      })
      element.dataset.taken = String(!element.dispatchEvent(paste))
    }, bytes)
    await expect(field(ipad)).toHaveAttribute('data-taken', 'false')
    await expect(selection_button(ipad)).toHaveAccessibleName('Add attachment')
    await field(ipad).evaluate((element, base64) => {
      const binary = atob(base64)
      const data = Uint8Array.from(binary, (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
      const paste = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true })
      element.dispatchEvent(paste)
    }, bytes)
    const label = 'Inspect attachment: Picture, 400 × 300'
    await expect(selection_button(ipad)).toHaveAccessibleName(label)
    await field_holds(field(ipad), 'Pasted.')
    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    expect(bound('poll').events[0]).toMatchObject({ crop: { width: 400, height: 300 } })

    await chat_open(stage)
    await expect(selection_button(stage)).toHaveAccessibleName('Add attachment')
    await choose(stage, 'mac.png', screen_quarters(640, 480), true)
    await expect(selection_button(stage)).toHaveAccessibleName(
      'Inspect attachment: Picture, 640 × 480',
    )
    await field(stage).fill('From the Mac.')
    await stage.screenshot({ path: test.info().outputPath('mac.png') })
    await send_button(stage).click()
    await field_holds(field(stage), '')
    const mac = mine(stage, 'From the Mac.')
    await expect(mac.getByRole('button', { name: 'Open picture' })).toBeVisible()

    await expect(mine(stage, 'Pasted.')).toContainText('Picture')
    await expect(mine(stage, 'Pasted.').getByRole('img')).toHaveCount(0)
  })
})

test('several pictures chosen at once are attached together', async ({
  browser,
  shared_board,
}) => {
  await shared_board.pad(browser, async ({ ipad }) => {
    await chat_open(ipad)
    const rows = ipad.locator('.chat__take--picture')
    const row = (name: string) => ipad.getByRole('group', { name, exact: true })
    const files = (sizes: readonly (readonly [number, number])[]) =>
      sizes.map(([width, height], index) => ({
        name: `${index}.png`,
        mimeType: 'image/png',
        buffer: screen_quarters(width, height),
      }))
    const first = ipad.waitForEvent('filechooser')
    await selection_button(ipad).click()
    await ipad.getByRole('menuitem', { name: /Add a picture/ }).click()
    const chooser = await first
    expect(chooser.isMultiple()).toBe(true)
    await chooser.setFiles(
      files([
        [400, 300],
        [320, 240],
        [200, 100],
      ]),
    )
    await expect(rows).toHaveCount(3)
    await expect(row('Picture 1 of 3, 400 × 300')).toBeVisible()
    await expect(row('Picture 3 of 3, 200 × 100')).toBeVisible()
    await expect(ipad.getByRole('menu', { name: 'Attach' })).toHaveCount(0)

    const second = ipad.waitForEvent('filechooser')
    await selection_button(ipad).click()
    await ipad.getByRole('button', { name: 'Add another picture' }).click()
    const sizes = [120, 140, 160, 180, 200, 220, 240, 260].map((w) => [w, 90] as const)
    await (await second).setFiles(files(sizes))
    await expect(rows).toHaveCount(10)
    await expect(row('Picture 10 of 10, 240 × 90')).toBeVisible()
    await expect(ipad.getByRole('alert')).toHaveText(
      'A message carries up to 10 pictures. Remove one.',
    )
  })
})

async function paste(page: Page, bytes: Buffer) {
  await field(page).evaluate((element, base64) => {
    const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
  }, bytes.toString('base64'))
}

test('ten pictures go with one message and the agent saves each of them', async ({
  browser,
  shared_board,
}) => {
  await shared_board.linked(browser, async ({ ipad, stage, bound, file }) => {
    await chat_open(ipad)
    const words = 'Compare these ten.'
    await field(ipad).fill(words)
    const rows = ipad.locator('.chat__take--picture')
    const row = (name: string) => ipad.getByRole('group', { name, exact: true })
    const remove = (name: string) => row(name).getByRole('button', { name: 'Remove picture' })

    await choose(ipad, 'one.png', screen_quarters(400, 300), true)
    await expect(row('Picture, 400 × 300')).toBeVisible()
    await expect(selection_button(ipad)).toHaveAccessibleName(
      'Inspect attachment: Picture, 400 × 300',
    )
    const chooser = ipad.waitForEvent('filechooser')
    await selection_button(ipad).click()
    await ipad.getByRole('button', { name: 'Add another picture' }).click()
    await (
      await chooser
    ).setFiles({ name: 'two.png', mimeType: 'image/png', buffer: screen_quarters(320, 240) })
    await expect(selection_button(ipad)).toHaveAccessibleName('Inspect attachment: 2 pictures')
    await expect(ipad.getByRole('dialog', { name: 'Attachment' })).toHaveCount(0)
    await paste(ipad, screen_quarters(200, 100))
    await expect(rows).toHaveCount(3)
    await expect(row('Picture 1 of 3, 400 × 300')).toBeVisible()
    await expect(row('Picture 3 of 3, 200 × 100')).toBeVisible()

    await remove('Picture 2 of 3, 320 × 240').click()
    await expect(rows).toHaveCount(2)
    await expect(row('Picture 2 of 2, 200 × 100')).toBeVisible()
    await paste(ipad, screen_quarters(640, 480))
    await expect(rows).toHaveCount(3)
    const later = [
      [120, 90],
      [160, 120],
      [180, 120],
      [240, 160],
      [260, 200],
      [300, 200],
      [360, 240],
    ] as const

    for (const [index, [width, height]] of later.entries()) {
      await paste(ipad, screen_quarters(width, height))
      await expect(rows).toHaveCount(4 + index)
    }

    await expect(row('Picture 10 of 10, 360 × 240')).toBeInViewport({ ratio: 1 })
    await expect(field(ipad)).toBeInViewport({ ratio: 1 })
    await expect(row('Picture 1 of 10, 400 × 300')).not.toBeInViewport()

    const well = ipad.locator('.chat__takes')
    await expect(well).toHaveAttribute('data-before', 'true')
    await expect(well).toHaveAttribute('data-after', 'false')
    expect(await well.evaluate((one) => getComputedStyle(one).scrollbarWidth)).toBe('none')

    await paste(ipad, screen_quarters(64, 64))
    await expect(ipad.getByRole('alert')).toHaveText(
      'A message carries up to 10 pictures. Remove one.',
    )
    await expect(rows).toHaveCount(10)
    await ipad.screenshot({ path: test.info().outputPath('ten.png') })
    await ipad.keyboard.press('Escape')
    await remove('Picture 10 of 10, 360 × 240').click()
    await expect(rows).toHaveCount(9)
    await paste(ipad, screen_quarters(360, 240))
    await expect(rows).toHaveCount(10)
    await field_holds(field(ipad), words)
    expect(bound('poll').events).toEqual([])

    await ipad.reload()
    await expect(rows).toHaveCount(10)
    await expect(row('Picture 3 of 10, 640 × 480')).toBeVisible()
    await expect(row('Picture 10 of 10, 360 × 240')).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('held.png') })
    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    await expect(rows).toHaveCount(0)
    await expect(selection_button(ipad)).toHaveAccessibleName('Add attachment')

    const group = mine(ipad, words).getByRole('group', { name: '10 pictures' })
    const sent = group.getByRole('button')
    await expect(sent).toHaveCount(4)
    await expect(sent.last()).toHaveAccessibleName('Open picture 4 of 10')
    await expect(sent.last()).toContainText('+6')
    await ipad.screenshot({ path: test.info().outputPath('sent.png') })
    await sent.last().click()
    const viewer = ipad.getByRole('dialog', { name: 'Pictures' })
    await expect(viewer.locator('img')).toHaveCount(10)
    const strip = viewer.locator('.viewer__strip')
    const page = await strip.evaluate((el) => el.clientWidth)
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(3 * page)
    await viewer.getByRole('button', { name: 'Close' }).click()
    await expect(viewer).toHaveCount(0)

    await ipad.reload()
    await chat_open(ipad)
    const kept = test.info().project.name !== 'webkit'
    await expect(kept ? sent : group.getByRole('img')).toHaveCount(4)
    await chat_open(stage)
    await expect(mine(stage, words)).toContainText('10 pictures')
    await expect(mine(stage, words).getByRole('img')).toHaveCount(0)

    const [event] = bound('poll').events
    expect(event).toMatchObject({ include_sketch: false, text: words, pictures_count: 10 })
    const pictures: { width: number; height: number; sha256: string }[] = [
      event.crop,
      ...event.crops,
    ]
    const sizes = pictures.map(({ width, height }) => ({ width, height }))
    expect(sizes).toEqual([
      { width: 400, height: 300 },
      { width: 200, height: 100 },
      { width: 640, height: 480 },
      ...later.map(([width, height]) => ({ width, height })),
    ])

    for (const [index, crop] of pictures.entries()) {
      const out = path.join(path.dirname(file), `picture-${index + 1}.png`)
      const place = index === 0 ? [] : ['--picture', String(index + 1)]
      const saved = bound('crop', '--event', event.id, ...place, '--out', out)
      expect(saved).toMatchObject({ status: 'success', picture: index + 1, sha256: crop.sha256 })
      const png = fs.readFileSync(out)
      expect(createHash('sha256').update(png).digest('hex')).toBe(crop.sha256)
      expect(quarters(png)).toEqual({
        ...sizes[index]!,
        corners: ['red', 'paper', 'paper', 'blue'],
      })
    }

    for (const place of ['11', '12', '0']) {
      const out = path.join(path.dirname(file), `none-${place}.png`)
      const none = bound('crop', '--event', event.id, '--picture', place, '--out', out)
      expect(none).toMatchObject({ status: 'failure', code: 'crop_unavailable' })
      expect(fs.existsSync(out)).toBe(false)
    }
  })
})
