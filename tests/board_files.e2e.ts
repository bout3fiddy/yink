// A file an agent shares is plain to see and to take: a PDF is a card on the canvas with its
// name, size and Download, and the board's files are one press away from the corner. The
// feature is behind a flag (src/shared/features.ts): switched off, nothing of it is left.

import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { board_linked } from './whiteboard_board'
import { board_home_open } from './top_strip'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const looked = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

// A tab change leaves the page grid as surely as closing its dialog.
// Keep its first list read outstanding, then reopen with real pictures.
function held_picture(page: Page) {
  return page.evaluateHandle(() => {
    const probe = { reads: 0, closed: false }
    const plain = window.fetch
    window.fetch = ((input, init) => {
      if (typeof input !== 'string' || !input.startsWith('/api/page-shots?')) {
        return plain(input, init)
      }
      if (++probe.reads > 1) return plain(input, init)
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          probe.closed = true
          reject(init.signal!.reason)
        }, { once: true })
      })
    }) as typeof window.fetch
    return probe
  })
}

test('a shared PDF is a card with Download, listed in the board files, and gone when off', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, cli, bound, root }) => {
    expect(cli('feature-on', '--name', 'files')).toMatchObject({
      code: 'feature_on',
    })
    const { screen_quarters } = await import('./picture_file')
    const pdf = path.join(root, 'What the whiteboard forgets.pdf')
    const bytes = Buffer.alloc(64 * 1024, 32)
    bytes.write('%PDF-1.6\n')
    bytes.write('%%EOF', bytes.length - 5)
    fs.writeFileSync(pdf, bytes)
    const png = path.join(root, 'Diagram.png')
    fs.writeFileSync(png, screen_quarters(240, 160))
    const kept = [pdf, png].map((name) => bound('picture', '--file', name))
    expect(kept[0]).toMatchObject({ code: 'pdf_kept' })
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(root, 'place.json')
    const adds = kept.map(({ shape }, i) => ({
      ...shape,
      x: 40,
      y: 120 + 220 * i,
    }))
    fs.writeFileSync(edit, JSON.stringify({ base_sequence: scene.base_sequence, adds }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')
    await canvas_editor(ipad)
    await looked(ipad)

    // On the canvas: the card says what the file is, and Download is in sight.
    const card = ipad.locator('.file-card')
    await expect(card).toBeVisible()
    await expect(card).toContainText('What the whiteboard forgets')
    await expect(card).toContainText('PDF, 64 KB')
    await ipad.screenshot({ path: test.info().outputPath('1-card.png') })
    const saved = ipad.waitForEvent('download', { timeout: 8000 })
    await card.getByRole('button', { name: 'Download What the whiteboard forgets' }).click()
    const save = card.getByRole('button', { name: /^Save / })
    await expect
      .poll(
        async () => (await card.textContent())?.includes('Downloaded') || (await save.isVisible()),
      )
      .toBe(true)
    if (await save.isVisible()) await save.click()
    const result = await saved
    expect(result.suggestedFilename()).toBe('What the whiteboard forgets.pdf')
    expect(fs.readFileSync(await result.path()).equals(bytes)).toBe(true)

    // From the board's home, its files open in the pages box, whose count is a switch; its
    // files are the PDF, not the picture.
    const pages = ipad.getByRole('dialog', { name: 'Pages' })
    const open_files = async () => {
      await board_home_open(ipad)
      await ipad.locator('.board-home__all').getByRole('button').click()
      await expect(pages).toBeVisible()
    }
    const picture = await held_picture(ipad)
    await open_files()
    const files = pages.getByRole('tab', { name: '1 file' })
    await expect(files).toHaveAttribute('aria-selected', 'true')
    await expect(pages.getByRole('listitem')).toHaveCount(1)
    const grid = pages.getByRole('tab', { name: '1 page' })
    await grid.click()
    await expect(grid).toBeFocused()
    // WebKit can deliver a click without moving focus to its button.
    // Reproduce that sequence even on the Chromium gate.
    await files.evaluate((tab) => {
      tab.addEventListener('mousedown', (event) => event.preventDefault(), { once: true })
    })
    await files.click()
    await expect(files).toBeFocused()
    await expect.poll(() => picture.evaluate((probe) => probe.closed)).toBe(true)
    await grid.click()
    await expect(pages.locator('.pages__shot img')).toHaveCount(1)
    expect(await picture.evaluate((probe) => probe.reads)).toBeGreaterThan(1)
    await files.click()
    await expect(files).toBeFocused()
    await expect(pages).not.toContainText('Diagram')
    const name = 'What the whiteboard forgets'
    const show = pages.getByRole('button', { name: 'Show on the board: ' + name })
    await expect(show).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('2-files.png') })
    await show.click()
    await expect(pages).toHaveCount(0)

    // On a phone, the same switch in the pages over the whole screen.
    await ipad.setViewportSize({ width: 390, height: 844 })
    await open_files()
    await expect(files).toHaveAttribute('aria-selected', 'true')
    await expect(show).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('3-phone-files.png') })
    await ipad.keyboard.press('Escape')
    await expect(pages).toHaveCount(0)

    // Off: the PDF is the plain card it was, and the board's home lists no files.
    expect(cli('feature-off', '--name', 'files')).toMatchObject({
      code: 'feature_off',
    })
    await looked(ipad)
    await expect(card).toHaveCount(0)
    await board_home_open(ipad)
    await expect(ipad.locator('.board-home__files')).toHaveCount(0)
    await ipad.keyboard.press('Escape')
    await expect(ipad.locator('.tl-shape[data-shape-type="geo"]')).toContainText(
      'What the whiteboard forgets',
    )
  })
})
