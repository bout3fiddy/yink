// A file an agent shares is plain to see and to take: a PDF is a card on the canvas with its
// name, size and Download, and the board's files are one press away from the corner. The
// feature is behind a flag (src/shared/features.ts): switched off, nothing of it is left.

import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { board_linked } from './whiteboard_board'
import { strip_open } from './top_strip'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const looked = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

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

    // In the list of boards: Files opens the board's shared files. The picture is no file.
    const boards = ipad.getByRole('button', { name: 'Boards', exact: true })
    await strip_open(ipad)
    await boards.click()
    const files = ipad.getByRole('button', { name: /^Files on this board/ })
    await files.click()
    const list = ipad.getByRole('dialog', { name: 'Files on this board' })
    await expect(list.getByRole('listitem')).toHaveCount(1)
    await expect(list).not.toContainText('Diagram')
    const name = 'What the whiteboard forgets'
    await expect(list.getByRole('button', { name: 'Show on the board: ' + name })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('2-list.png') })
    await list.getByRole('button', { name: 'Show on the board: ' + name }).click()
    await expect(list).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('3-gone-to.png') })

    // On a phone the same row is in the list of boards, and the sheet rises from the foot.
    await ipad.setViewportSize({ width: 390, height: 844 })
    await ipad.keyboard.press('Escape')
    await strip_open(ipad)
    await boards.click()
    await ipad.screenshot({ path: test.info().outputPath('4-phone-list.png') })
    await files.click()
    await expect(list).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('4-phone.png') })
    await list.getByRole('button', { name: 'Done' }).click()
    await expect(list).toHaveCount(0)

    // Off: the PDF is the plain card it was, and the list of boards has no Files.
    expect(cli('feature-off', '--name', 'files')).toMatchObject({
      code: 'feature_off',
    })
    await looked(ipad)
    await expect(card).toHaveCount(0)
    if (!(await files.isVisible())) {
      await strip_open(ipad)
      await boards.click()
    }
    await expect(ipad.getByRole('complementary', { name: 'Boards' })).toBeVisible()
    await expect(files).toHaveCount(0)
    await expect(ipad.locator('.tl-shape[data-shape-type="geo"]')).toContainText(
      'What the whiteboard forgets',
    )
  })
})
