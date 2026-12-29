import { expect, test } from './journey'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { command, ipad_portrait, pen_take, start_disposable, stroke } from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true })

const heard_within_ms = 400
const strokes = 5

test('a pen alone on the board is heard as it writes', async ({ page }) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-pace-'))
  const root = path.join(parent, 'board')

  try {
    const bun = process.env.BUN ?? 'bun'
    const made = spawnSync(bun, ['tests/fixtures/native_views.ts', root, 'ink-plain'], {
      encoding: 'utf8',
      timeout: 10_000,
    })
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    const finished = async () => {
      const response = await fetch(`${origin}/api/drawing.json?session=${session}`)
      const shapes = (await response.json()) as { type: string; props: { isComplete: boolean } }[]
      return shapes.filter((shape) => shape.type === 'draw' && shape.props.isComplete).length
    }
    await page.goto(`${origin}/s/${session}`)
    await pen_take(page)
    await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
    const before = await finished()

    for (let n = 1; n <= strokes; n += 1) {
      await stroke(page, { x: 200 + n * 40, y: 400 }, { x: 12, y: 30 })
      const lifted_ms = performance.now()

      while ((await finished()) < before + n) {
        expect(performance.now() - lifted_ms, `stroke ${n}`).toBeLessThan(heard_within_ms)
        await new Promise((resolve) => setTimeout(resolve, 15))
      }

      await page.waitForTimeout(130 + n * 70)
    }
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
