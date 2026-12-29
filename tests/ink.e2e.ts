import { expect, test, type Page } from './journey'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { child_start, child_stop, contexts_close } from './board_child'
import { fit_drawing, expect_framed } from './one_canvas'
import { pixels_read } from './screen_pixels'
import { pen_take } from './whiteboard_board'

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli_entry = path.join(repo_root, 'src', 'cli', 'main.ts')
const bun = process.env.BUN ?? 'bun'

const ink_width_min_px = 1.4
const zoom_floor_tldraw = 0.05

let data_directory = ''
let port = 0
let server: ChildProcess | null = null

test.beforeAll(async () => {
  data_directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-ink-e2e-'))
  fs.writeFileSync(path.join(data_directory, 'native.generation'), `n1-${'2'.repeat(32)}`, {
    flag: 'wx',
  })
  const serve = (at: number) =>
    spawn(bun, [cli_entry, 'serve', '--port', String(at)], {
      cwd: repo_root,
      env: { ...process.env, BOARD_DATA_DIR: data_directory },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
  ;({ child: server, port } = await child_start(serve, '/api/status'))
})

test.afterAll(async () => {
  try {
    if (server !== null) await child_stop(server)
  } finally {
    if (data_directory !== '') fs.rmSync(data_directory, { recursive: true, force: true })
  }
})

type Stroke = { props: { scale: number } }

async function strokes(): Promise<Stroke[]> {
  const response = await fetch(`http://127.0.0.1:${port}/api/drawing.json`)
  return (await response.json()) as Stroke[]
}

async function stroke_draw(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y)
  await page.mouse.down()

  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(x + step * 8, y + Math.sin(step) * 20, { steps: 2 })
  }

  await page.mouse.up()
}

const zoom_read = async (page: Page): Promise<number> =>
  Number(
    await page
      .locator('section[aria-label="Canvas"] .tl-container')

      .first()
      .evaluate((container) => getComputedStyle(container).getPropertyValue('--tl-zoom')),
  )

async function line_width_min_px(page: Page): Promise<number | null> {
  const zoom = await zoom_read(page)
  const widths = await page
    .locator('section[aria-label="Canvas"] .tl-shape[data-shape-type="draw"] path[stroke]')
    .evaluateAll((paths) => paths.map((path) => parseFloat(getComputedStyle(path).strokeWidth)))
  return widths.length === 0 ? null : Math.min(...widths) * zoom
}

async function grid_contrast(page: Page, screenshot?: string) {
  const pixels = await pixels_read(page, 5000)
  let darkest = 255
  let lightest = 0

  for (let y = 120; y < 216; y++) {
    for (let x = 200; x < 296; x++) {
      const light = pixels.data[4 * (y * pixels.width + x)]!
      darkest = Math.min(darkest, light)
      lightest = Math.max(lightest, light)
    }
  }

  expect(lightest).toBe(251)

  if (screenshot) fs.writeFileSync(screenshot, pixels.png)

  return lightest - darkest
}

test('ink written and shown far zoomed out is never a hairline', async ({ browser }, info) => {
  const origin = `http://127.0.0.1:${port}`
  const contexts = [
    await browser.newContext({ viewport: { width: 640, height: 480 } }),
    await browser.newContext({ viewport: { width: 1180, height: 820 } }),
  ]

  try {
    const stage = await contexts[0]!.newPage()
    const ipad = await contexts[1]!.newPage()
    await stage.goto(origin + '/s/default')
    await ipad.goto(`${origin}/s/default`)
    await expect(ipad.getByRole('region', { name: 'Canvas' })).toBeVisible()
    await expect(ipad.getByRole('tab')).toHaveCount(0)
    await pen_take(ipad)

    await stage.mouse.move(300, 240)
    await stage.mouse.wheel(1500, 1600)

    await stroke_draw(ipad, 500, 400)
    const first_ink = stage.locator('.surface .tl-shape[data-shape-type="draw"]').first()
    await expect.poll(async () => (await strokes()).length).toBe(1)
    await fit_drawing(stage)
    await expect_framed(first_ink)
    await expect(stage.getByRole('button', { name: 'Recenter board' })).toHaveCount(0)
    const scales = async () => (await strokes()).map((stroke) => Math.round(stroke.props.scale))
    await expect.poll(scales).toEqual([1])
    const normal = await grid_contrast(ipad, info.outputPath('grid-normal.png'))
    expect(normal).toBeGreaterThanOrEqual(20)

    await ipad.mouse.move(500, 400)
    await ipad.keyboard.down('Control')

    for (let step = 0; step < 60; step += 1) await ipad.mouse.wheel(0, 200)

    await ipad.keyboard.up('Control')
    await expect.poll(() => zoom_read(ipad)).toBeCloseTo(zoom_floor_tldraw, 5)
    await expect.poll(() => line_width_min_px(ipad)).toBeGreaterThanOrEqual(ink_width_min_px)

    const far = await grid_contrast(ipad, info.outputPath('grid-far.png'))
    expect(far).toBeLessThanOrEqual(6)

    const unfaded = await ipad.addStyleTag({ content: '.surface .tl-grid { opacity: 1 }' })
    expect(await grid_contrast(ipad)).toBeGreaterThan(6)
    await unfaded.evaluate((style) => style.parentNode!.removeChild(style))
    console.log(`Grid contrast (of 255): normal ${normal}, far ${far}`)

    await stroke_draw(ipad, 150, 150)
    await stroke_draw(ipad, 950, 700)
    await expect.poll(scales).toEqual([1, 1 / zoom_floor_tldraw, 1 / zoom_floor_tldraw])

    await fit_drawing(stage)
    await expect.poll(() => zoom_read(stage)).toBeLessThan(zoom_floor_tldraw)
    expect(await zoom_read(stage)).toBeGreaterThan(0)
    await expect.poll(() => line_width_min_px(stage)).toBeGreaterThanOrEqual(ink_width_min_px)
  } finally {
    console.log(`contexts closed after ${await contexts_close(contexts)}ms`)
  }
})
