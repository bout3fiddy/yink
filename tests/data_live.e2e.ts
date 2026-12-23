// Work shown as it goes on: a track of steps, the leaf of a file and its code follow the feed
// with nobody touching the board, and a finger on another lane follows that one instead.

import { expect, test } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open } from '../src/runtime/sqlite'
import { camera_rested } from './canvas_editor'
import { finger_tap, pencil_owned } from './finger'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const feed = 'work'
const run = `(SELECT CASE :run WHEN 'now' THEN (SELECT MAX(run) FROM steps) ELSE :run END)`
const track = `SELECT label, state, since_ms FROM steps WHERE run = ${run} ORDER BY ord`
const lanes = `SELECT run AS lane, 'Run ' || run AS lane_label, label, state, since_ms,
  'run' AS set_key, run AS set_val FROM steps ORDER BY run, ord`
const leaf = `SELECT 'leaf' AS kind, 'file ' || ${run} AS label, 0 AS line, 90 AS lines, 'walk' AS mood
  UNION ALL SELECT 'part', 'save', 40, 20, ''
  UNION ALL SELECT 'mark', inside, line, 1, '' FROM marks WHERE run = ${run}`
const code = `SELECT 12 AS n, '  const run = ' || ${run} AS text, 'mark' AS tone`
const dials = `SELECT 'Machines free' AS label, '9 of 10' AS value_text, 0.9 AS ratio, 10 AS steps`

const shape = (id: string, y: number, h: number, widget: object, meta = {}) => ({
  id: `shape:new-${id}`,
  type: 'geo',
  parentId: 'page:page',
  x: 100,
  y,
  isLocked: true,
  meta: { view_anchor: { id: 'work', label: 'Work', home: true }, widget, ...meta },
  props: { geo: 'card', w: 700, h, dash: 'none', fill: 'none' },
})

function feed_open(root: string) {
  const file = path.join(root, 'feeds', `${feed}.sqlite`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = sqlite_open(file)
  db.exec('CREATE TABLE steps (run INT, ord INT, label TEXT, state TEXT, since_ms INT);')
  db.exec('CREATE TABLE marks (run INT, inside TEXT, line INT);')
  const put = (at: number, state: string) =>
    db.exec(`INSERT INTO steps VALUES (${at}, 0, 'Read', 'done', NULL),
      (${at}, 1, 'Prove', '${state}', ${Date.now() - 65_000});`)
  return { db, put }
}

test('the board follows the work by itself, and a finger follows another lane', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    const { db, put } = feed_open(root)
    put(7, 'now')
    const { base_sequence } = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const adds = [
      shape(
        'track',
        100,
        92,
        { kind: 'track', feed, sql: track },
        { state_defaults: { run: 'now' } },
      ),
      shape('lanes', 210, 100, { kind: 'track', feed, sql: lanes }),
      shape('leaf', 330, 300, { kind: 'leaf', feed, sql: leaf }),
      shape('code', 650, 60, { kind: 'code', feed, sql: code }),
      shape('dials', 730, 160, { kind: 'dials', feed, sql: dials }),
    ]
    const edit = path.join(root, 'work.json')
    fs.writeFileSync(edit, JSON.stringify({ base_sequence, adds, updates: [], deletes: [] }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')
    await ipad.evaluate(pencil_owned)
    await ipad.reload()

    const leaf_of = (name: string) => ipad.getByRole('img', { name })
    await expect(leaf_of('file 7, 90 lines')).toBeVisible()
    await expect(ipad.locator('.dv-stop[data-state="now"]')).toContainText(/Prove1:\d\d/)
    await expect(ipad.locator('.dl-beetle')).toHaveAttribute('data-does', 'walk')
    await expect(ipad.locator('.dl-hole')).toHaveCount(0)

    const dial = ipad.getByRole('listitem').filter({ hasText: 'Machines free' })
    await expect(dial).toContainText('9 of 10')
    await expect(dial.locator('path[data-full="true"]')).toHaveCount(9)

    put(8, 'now')
    db.exec("INSERT INTO marks VALUES (8, 'save', 44);")
    await expect(leaf_of('file 8, 90 lines. line 44 in save')).toBeVisible()
    await expect(ipad.locator('.dl-hole')).toHaveCount(1)
    await expect(ipad.locator('.dv-line')).toContainText('const run = 8')

    await camera_rested(ipad)
    const lane = (await ipad.getByRole('button', { name: /^Run 7/ }).boundingBox())!
    await finger_tap(ipad, { x: lane.x + 40, y: lane.y + lane.height / 2 })
    await expect(leaf_of('file 7, 90 lines')).toBeVisible()
    await expect(ipad.locator('.dv-line')).toContainText('const run = 7')
    db.close()
  })
})
