import { expect, test } from './journey'
import { canvas_editor } from './canvas_editor'
import { board_pad } from './whiteboard_board'

test.use({ trace: 'off' })

test('the pad opens a board on its drawing, then where the person last was', async ({
  browser,
}) => {
  await board_pad(browser, async ({ ipad, origin, session }) => {
    const far = { x: 5000, y: 9000, w: 400, h: 300 }
    await (
      await canvas_editor(ipad)
    ).evaluate((editor, far) => {
      editor.createShape({ type: 'geo', x: far.x, y: far.y, props: { w: far.w, h: far.h } })
    }, far)
    const camera = async () => {
      const editor = await canvas_editor(ipad)
      return editor.evaluate((editor) => {
        const { x, y, z } = editor.getCamera()
        const view = editor.getViewportPageBounds()
        return { x, y, z, view: { x: view.x, y: view.y, maxX: view.maxX, maxY: view.maxY } }
      })
    }
    const sees = (view: { x: number; y: number; maxX: number; maxY: number }) =>
      view.x <= far.x && view.y <= far.y && view.maxX >= far.x + far.w && view.maxY >= far.y + far.h

    expect(sees((await camera()).view)).toBe(false)
    const held = async () => {
      const shapes = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
      return (shapes as unknown[]).length
    }
    await expect.poll(held).toBe(1)
    await ipad.reload()
    await expect.poll(async () => sees((await camera()).view)).toBe(true)

    const chosen = { x: -4800, y: -8950, z: 2 }
    await (
      await canvas_editor(ipad)
    ).evaluate((editor, chosen) => {
      editor.setCamera(chosen, { immediate: true })
    }, chosen)
    const stored = () =>
      ipad.evaluate(() => {
        const key = Object.keys(localStorage).filter((k) => /\.camera\./.test(k))
        return key.length === 1 ? localStorage.getItem(key[0]!) : `${key.length} kept`
      })
    await expect.poll(stored).toBe(JSON.stringify(chosen))
    await ipad.reload()
    await expect.poll(async () => (await camera()).z).toBe(2)
    expect(await camera()).toMatchObject(chosen)

    await ipad.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => /\.camera\./.test(k))!
      localStorage.setItem(key, '{"x":"<img>","y":0,"z":1}')
    })
    await ipad.reload()
    await expect.poll(async () => sees((await camera()).view)).toBe(true)
  })
})
