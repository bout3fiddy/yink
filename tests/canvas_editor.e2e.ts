import { expect, test } from './journey'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canvas_editor, editor_canvas } from './canvas_editor'
import { command, start_disposable } from './whiteboard_board'

test('the editor is read from its own canvas, never the stand-in before it', async ({ page }) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-editor-'))
  const root = path.join(parent, 'board')
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))

  try {
    const fixture = ['tests/fixtures/native_views.ts', root]
    const made = spawnSync(process.env.BUN ?? 'bun', fixture, { encoding: 'utf8', timeout: 10_000 })
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)

    let asked = false
    await page.route(/Shantell_Sans-[^/]*\.woff2$/, async (route) => {
      asked = true
      await held
      await route.continue()
    })
    await page.goto(`${origin}/s/${session}`)

    await expect.poll(() => asked).toBe(true)
    await expect(page.locator('.surface .tl-canvas')).toBeVisible()
    await expect(editor_canvas(page)).toHaveCount(0)

    const read = canvas_editor(page)
    release()
    const editor = await read
    expect(await editor.evaluate((e) => e.getShape('shape:scene-house')?.type)).toBe('geo')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
