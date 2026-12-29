import { expect, test } from './journey'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { screen_quarters } from './picture_file'
import { command, ipad_portrait, start_disposable } from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true, deviceScaleFactor: 2 })

test('Paste at the foot of the tools puts a copied picture in view, and only a picture', async ({
  page,
  context,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'toolbar-paste-'))
  const root = path.join(parent, 'board')

  try {
    const made = spawnSync(
      process.env.BUN ?? 'bun',
      ['tests/fixtures/native_views.ts', root, 'ink-plain'],
      { encoding: 'utf8', timeout: 10_000 },
    )
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    await start_disposable(root)
    const { port } = new URL(command(root, 'status', '--session', session).stage_url)
    const origin = `http://localhost:${port}`
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.goto(`${origin}/s/${session}`)
    const tools = page.getByRole('navigation', { name: 'Drawing tools' })
    const paste = tools.getByRole('button', { name: 'Paste picture' })
    const fit = tools.getByRole('button', { name: 'Fit drawing' })
    const pictures = page.locator('.tl-shape[data-shape-type="image"]')
    const nothing = page.getByText('There is no picture to paste. Copy one first.')

    await expect(paste).toBeVisible()
    const labels = await tools
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
    expect(labels.slice(-2)).toEqual(['Fit drawing', 'Paste picture'])
    await expect(paste).toBeEnabled()
    const under = (await paste.boundingBox())!
    const over = (await fit.boundingBox())!
    expect(under.x).toBe(over.x)
    expect(under.y - (over.y + over.height)).toBeLessThan(8)

    await page.evaluate(() => {
      const state = { asked_in: [] as string[] }
      const read = navigator.clipboard.read.bind(navigator.clipboard)
      navigator.clipboard.read = () => {
        state.asked_in.push(window.event?.type ?? 'nothing')
        return read()
      }
      Object.assign(window, { paste_asking: state })
    })

    await page.evaluate(() => navigator.clipboard.writeText('words'))
    await paste.tap()
    await expect(nothing).toBeVisible()
    await expect(pictures).toHaveCount(0)

    await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const picture = new Blob([bytes], { type: 'image/png' })
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })])
    }, screen_quarters(320, 200).toString('base64'))
    await paste.tap()
    await expect(pictures).toHaveCount(1)
    const box = (await pictures.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - ipad_portrait.width / 2)).toBeLessThan(4)
    expect(Math.abs(box.y + box.height / 2 - ipad_portrait.height / 2)).toBeLessThan(4)
    await page.screenshot({ path: test.info().outputPath('toolbar-paste.png') })
    const asked = await page.evaluate(() => (window as any).paste_asking.asked_in)
    expect(asked).toEqual(['click', 'click'])

    await context.clearPermissions()
    await paste.tap()
    await page.waitForTimeout(500)
    await expect(pictures).toHaveCount(1)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
