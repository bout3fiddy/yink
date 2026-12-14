// A board with views opens at the cost of what it shows. The dense sheet holds 342 cranes that
// its view at rest hides, each named in words; a text is measured by laying it out in the page.
import { expect, test } from './journey'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { command, ipad_landscape, start_disposable } from './whiteboard_board'
import { fit_drawing } from './one_canvas'

const cranes = 342

test.use({ trace: 'off', viewport: ipad_landscape, hasTouch: true })

// Counts the layouts of shown and of hidden words, and notes both on the first frame that has
// a shape in the page.
function measure_probe() {
  const seen = { shown: 0, hidden: 0, built: 0, shown_at_first_shape: -1, hidden_at_first_shape: -1 }
  const measured = new WeakSet<Node>()
  Object.assign(window, { boardOpenSample: seen })
  const rect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () {
    const label = this.closest('.tl-text-measure')
    const words = label?.textContent

    if (words === 'Crane') {
      seen.hidden += 1
      if (label?.firstChild && !measured.has(label.firstChild)) {
        measured.add(label.firstChild)
        seen.built += 1
      }
    } else if (words) seen.shown += 1

    return rect.call(this)
  }
  const watch = () => {
    if (!document.querySelector('.tl-shape')) return void requestAnimationFrame(watch)

    seen.shown_at_first_shape = seen.shown
    seen.hidden_at_first_shape = seen.hidden
  }
  requestAnimationFrame(watch)
}

test('a dense board opens without laying out the texts its view hides', async ({ page }) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'board-open-'))
  const root = path.join(parent, 'board')
  const made = execFileSync('bun', ['tests/fixtures/native_views.ts', root, '--dense'])
  const { session } = JSON.parse(String(made)) as { session: string }
  const sample = () =>
    page.evaluate(() => (window as any).boardOpenSample as Record<string, number>)

  try {
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    await page.addInitScript(measure_probe)
    await page.goto(`${origin}/s/${session}/draw`)
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
    await expect.poll(async () => (await sample()).shown_at_first_shape).toBeGreaterThan(0)
    expect((await sample()).hidden_at_first_shape).toBe(0)
    await expect(page.locator('[data-shape-id^="shape:scene-crane"]')).toHaveCount(0)

    // The hidden ones are laid out afterwards, so that choosing their view does not wait for it.
    await expect.poll(async () => (await sample()).hidden).toBeGreaterThanOrEqual(cranes)
    // Measure every shape. Within a batch, repeated words should reuse the markup
    // already laid out. Rebuilding it 342 times stalled the first interaction.
    const { built, hidden } = await sample()
    expect(built).toBeGreaterThan(0)
    expect(built).toBeLessThan(hidden! / 2)

    // The last label starts well outside the viewport. It must gain its contents
    // when it comes into view, without waiting for another edit to redraw it.
    const last = page.locator('.surface [data-shape-id="shape:scene-caption-341"] .tl-rich-text')
    await expect(last).toHaveCount(0)
    await fit_drawing(page)
    await expect(last).toHaveText('Home')
    await expect(last).toBeInViewport()
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
