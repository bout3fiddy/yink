// Live plots and stones on the board, by finger. The board takes every finger press, to pan, and
// once kept the taps too, so nothing on a dashboard answered. A tap is given back to the mark
// under it; a drag from the same place still moves the paper.

import { expect, test } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open } from '../src/runtime/sqlite'
import { camera_rested, canvas_editor } from './canvas_editor'
import { finger_draw, finger_tap, pencil_owned } from './finger'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const shape = (id: string, x: number, w: number, h: number, meta: object) => ({
  id: `shape:new-${id}`,
  type: 'geo',
  parentId: 'page:page',
  x,
  y: 200,
  isLocked: true,
  meta,
  props: { geo: 'card', w, h, dash: 'none', fill: 'none' },
})

const scatter = `SELECT x, y, label, 'Never checked' AS sub, 1 AS hollow, 1 AS named,
  'picked' AS set_key, label AS set_val, 'Look inside' AS action_label FROM files`
const picked = `SELECT 'Picked ' || :picked AS title`
const stone = `SELECT 'A stone' AS label`

function feed_write(root: string) {
  const file = path.join(root, 'feeds', 'plots.sqlite')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = sqlite_open(file)
  db.exec(`CREATE TABLE files (x INTEGER, y INTEGER, label TEXT);
    INSERT INTO files VALUES (18, 1400, 'simulator.ts'), (4, 200, 'help.ts');`)
  db.close()
}

test('a finger reads a plot, follows its word and presses a stone, and still pans', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    feed_write(root)
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const home = { id: 'home', label: 'Start', home: true }
    const feed = 'plots'
    const plot = { kind: 'plot', form: 'scatter', feed, sql: scatter, x_label: 'edits' }
    const adds = [
      shape('says', 100, 300, 60, {
        view_anchor: home,
        state_defaults: { picked: 'none' },
        widget: { kind: 'header', feed, sql: picked },
      }),
      { ...shape('plot', 100, 400, 260, { view_anchor: home, widget: plot }), y: 280 },
      {
        ...shape('stone', 100, 160, 60, {
          view_anchor: home,
          bind: { feed, sql: stone, tap_set: { picked: 'the stone' } },
        }),
        y: 560,
      },
      shape('far', 2400, 300, 60, {
        view_anchor: { id: 'far', label: 'Far' },
        widget: { kind: 'header', feed, title: 'Far away', sql: `SELECT 'Far away' AS title` },
      }),
    ]
    const edit = path.join(root, 'plots.json')
    const { base_sequence } = scene
    fs.writeFileSync(edit, JSON.stringify({ base_sequence, adds, updates: [], deletes: [] }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    await ipad.evaluate(pencil_owned)
    await ipad.reload()
    const nav = ipad.getByRole('navigation', { name: 'Canvas views' })
    await nav.getByRole('button', { name: 'Start' }).click()
    await camera_rested(ipad)
    await expect(ipad.locator('.dp-dot')).toHaveCount(2)
    await expect(ipad.getByRole('heading', { name: 'Picked none' })).toBeVisible()

    const middle = async (selector: string) => {
      const box = (await ipad.locator(selector).last().boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    // The first row is drawn last, on top.
    const dot = await middle('.dp-dot')
    await finger_tap(ipad, dot)
    await expect(ipad.locator('.dp-read')).toContainText('simulator.ts')
    await finger_tap(ipad, await middle('.dp-read button'))
    await expect(ipad.getByRole('heading', { name: 'Picked simulator.ts' })).toBeVisible()
    // Its word followed, the card is done with.
    await expect(ipad.locator('.dp-read')).toHaveCount(0)

    await finger_tap(ipad, await middle('.dw-stone'))
    await expect(ipad.getByRole('heading', { name: 'Picked the stone' })).toBeVisible()

    const editor = await canvas_editor(ipad)
    const before = await editor.evaluate((each) => each.getCamera().y)
    await finger_draw(ipad, await middle('.dw-stone'), -120)
    await expect.poll(() => editor.evaluate((each) => each.getCamera().y)).toBeLessThan(before)
  })
})
