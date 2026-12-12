// A board on a touch screen that has never met a Pencil takes a finger as the pen: with the pen
// held one finger draws, and is told once that two move the board. With nothing held one finger
// moves the board; held still first, it picks up what is under it and moves it, or chooses what
// it is dragged across; a tap on the empty board lets go. The first Pencil makes it the pen, and
// the device keeps that: after a reload a finger beside the pen draws nothing.

import { expect, test, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { command, ipad_portrait, soon, start_disposable, stroke } from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true, deviceScaleFactor: 2 })

type Point = { x: number; y: number }

// One finger down at `from`, held `held_ms`, then drawn in eight steps to `to`, and lifted.
async function finger_drag(page: Page, from: Point, to: Point, held_ms = 0) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, touchPoints: object[]) =>
    soon(cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never))

  try {
    await send('touchStart', [{ ...from, id: 1 }])

    if (held_ms > 0) await page.waitForTimeout(held_ms)

    for (let step = 1; step <= 8; step += 1) {
      const x = from.x + ((to.x - from.x) * step) / 8
      const y = from.y + ((to.y - from.y) * step) / 8
      await send('touchMove', [{ x, y, id: 1 }])
    }

    // Still a moment before the lift, so the board stops where the finger left it.
    await page.waitForTimeout(120)
    await send('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

const finger_tap = (page: Page, at: Point) => finger_drag(page, at, at)

async function board(page: Page) {
  const editor = await canvas_editor(page)
  return editor.evaluate((e) => ({
    pen_mode: e.getInstanceState().isPenMode,
    camera: e.getCamera(),
    chosen: e.getSelectedShapeIds() as string[],
    strokes: e
      .getCurrentPageShapes()
      .filter((shape) => shape.type === 'draw')
      .map((shape) => ({ id: shape.id as string, x: shape.x, y: shape.y })),
  }))
}

test('a finger is the pen until a Pencil touches the board, and the device keeps that', async ({
  page,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'finger-draws-'))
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
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    await page.goto(`${origin}/s/${session}/draw`)
    const pen = page.getByRole('button', { name: 'Pen', exact: true })

    // The board opens with nothing held: one finger moves it and draws nothing. With the pen
    // held from the start, the person's phone scribbled where they had meant to move the board.
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    const opened = await board(page)
    expect(opened.pen_mode).toBe(false)
    await finger_drag(page, { x: 600, y: 900 }, { x: 500, y: 800 })
    await expect.poll(async () => (await board(page)).camera).not.toEqual(opened.camera)
    expect((await board(page)).strokes).toEqual(opened.strokes)

    // And back, so the board below lies where the rest expects it.
    await finger_drag(page, { x: 500, y: 800 }, { x: 600, y: 900 })
    await expect.poll(async () => (await board(page)).camera).toEqual(opened.camera)
    const before = await board(page)
    expect(before.strokes).toEqual(opened.strokes)

    // The pen held: one finger draws, and is told once how the board goes.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    await finger_drag(page, { x: 300, y: 600 }, { x: 420, y: 660 })
    const line = before.strokes.length
    await expect.poll(async () => (await board(page)).strokes.length).toBe(line + 1)
    const told = page.getByRole('status').filter({ hasText: 'Draw with one finger.' })
    await expect(told).toHaveText('Draw with one finger. Two fingers move the board.')

    // Nothing held: one finger moves the board and draws nothing.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    const drawn = await board(page)
    await finger_drag(page, { x: 600, y: 900 }, { x: 500, y: 800 })
    const moved = await board(page)
    expect(moved.strokes).toEqual(drawn.strokes)
    expect(moved.chosen).toEqual([])
    const z = drawn.camera.z
    expect(moved.camera.x - drawn.camera.x).toBeCloseTo(-100 / z, 0)
    expect(moved.camera.y - drawn.camera.y).toBeCloseTo(-100 / z, 0)

    // Held still on the stroke first, the finger picks it up and moves it, the board kept still.
    const stroke_at = { x: 360 - 100, y: 630 - 100 }
    await finger_drag(page, stroke_at, { x: stroke_at.x + 120, y: stroke_at.y }, 450)
    const carried = await board(page)
    expect(carried.camera).toEqual(moved.camera)
    expect(carried.chosen).toEqual([moved.strokes[line]!.id])
    expect(carried.strokes[line]!.x - moved.strokes[line]!.x).toBeCloseTo(120 / z, -1)

    // A tap on the empty board lets go.
    await finger_tap(page, { x: 600, y: 1000 })
    await expect.poll(async () => (await board(page)).chosen).toEqual([])

    // Held still on the empty board, the finger chooses what it is dragged across.
    const across = { x: stroke_at.x + 120, y: stroke_at.y }
    const corner = (by: number) => ({ x: across.x + by * 120, y: across.y + by * 90 })
    await finger_drag(page, corner(-1), corner(1), 450)
    const brushed = await board(page)
    expect(brushed.chosen).toContain(moved.strokes[line]!.id)
    expect(brushed.camera).toEqual(moved.camera)
    expect(brushed.strokes).toEqual(carried.strokes)
    await finger_tap(page, { x: 600, y: 1000 })
    await expect.poll(async () => (await board(page)).chosen).toEqual([])

    // A finger tap on an unselected stroke chooses it, and dragging directly over an unselected
    // stroke pans the board without nudging the stroke.
    await finger_tap(page, across)
    await expect.poll(async () => (await board(page)).chosen).toEqual([moved.strokes[line]!.id])
    await finger_tap(page, { x: 600, y: 1000 })
    await expect.poll(async () => (await board(page)).chosen).toEqual([])
    const before_over = await board(page)
    await finger_drag(page, across, { x: across.x - 80, y: across.y - 60 })
    const after_over = await board(page)
    expect(after_over.strokes).toEqual(before_over.strokes)
    expect(after_over.chosen).toEqual([])
    expect(after_over.camera.x - before_over.camera.x).toBeCloseTo(-80 / z, 0)
    expect(after_over.camera.y - before_over.camera.y).toBeCloseTo(-60 / z, 0)

    // The first Pencil makes it the pen, and the device keeps that.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    await stroke(page, { x: 300, y: 300 }, { x: 30, y: 10 })
    await expect.poll(async () => (await board(page)).pen_mode).toBe(true)
    await page.reload()
    await expect(pen).toHaveAttribute('aria-pressed', 'false')

    // With all tools off on an iPad (pen_mode true): one finger, the Pencil, and a mouse all
    // pan the board even when starting over an unselected shape; a Pencil tap or mouse click
    // chooses a shape, while a finger tap does not.
    const idle_pad = await board(page)
    expect(idle_pad.pen_mode).toBe(true)
    await finger_drag(page, { x: 600, y: 900 }, { x: 520, y: 840 })
    const pad_finger_pan = await board(page)
    expect(pad_finger_pan.camera.x).not.toBe(idle_pad.camera.x)
    expect(pad_finger_pan.strokes).toEqual(idle_pad.strokes)

    // Pencil drag starting on the freshly drawn stroke pans without moving it.
    const box = (await page.locator('.tl-shape[data-shape-type="draw"]').last().boundingBox())!
    const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await stroke(page, mid, { x: -30, y: -20 })
    await page.waitForTimeout(200)
    const pad_pen_pan = await board(page)
    expect(pad_pen_pan.camera.x).not.toBe(pad_finger_pan.camera.x)
    expect(pad_pen_pan.strokes).toEqual(pad_finger_pan.strokes)
    expect(pad_pen_pan.chosen).toEqual([])

    // Pencil tap chooses the stroke; mouse drag over empty/unselected pans; mouse click chooses.
    const box2 = (await page.locator('.tl-shape[data-shape-type="draw"]').last().boundingBox())!
    const mid2 = { x: box2.x + box2.width / 2, y: box2.y + box2.height / 2 }
    await stroke(page, mid2, { x: 0, y: 0 })
    await expect.poll(async () => (await board(page)).chosen.length).toBe(1)
    await stroke(page, { x: 600, y: 1000 }, { x: 0, y: 0 })
    await expect.poll(async () => (await board(page)).chosen).toEqual([])

    const before_mouse = await board(page)
    await page.mouse.move(mid2.x, mid2.y)
    await page.mouse.down()
    await page.mouse.move(mid2.x + 80, mid2.y + 40, { steps: 6 })
    await page.waitForTimeout(100)
    await page.mouse.up()
    const after_mouse = await board(page)
    expect(after_mouse.camera.x).not.toBe(before_mouse.camera.x)
    expect(after_mouse.strokes).toEqual(before_mouse.strokes)
    expect(after_mouse.chosen).toEqual([])
    const box3 = (await page.locator('.tl-shape[data-shape-type="draw"]').last().boundingBox())!
    await page.mouse.click(box3.x + box3.width / 2, box3.y + box3.height / 2)
    await expect.poll(async () => (await board(page)).chosen.length).toBe(1)

    // With the Pen held again in pen_mode, a finger still draws nothing and pans nothing.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    const kept = await board(page)
    expect(kept.pen_mode).toBe(true)
    await finger_drag(page, { x: 300, y: 900 }, { x: 420, y: 960 })
    await page.waitForTimeout(300)
    expect((await board(page)).strokes).toEqual(kept.strokes)
    expect((await board(page)).camera).toEqual(kept.camera)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
