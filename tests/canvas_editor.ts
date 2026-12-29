import { expect, type Page } from '@playwright/test'
import type { Editor } from 'tldraw'

export function editor_canvas(page: Page) {
  return page.locator('.surface .tl-canvas[data-testid="canvas"]')
}

export const canvas_only = ':not(.tldraw-svg-export *)'

export function canvas_editor(page: Page) {
  return editor_canvas(page).evaluateHandle((canvas) => {
    type Fiber = { return: Fiber | null; memoizedProps?: { value?: Editor } }
    const key = Object.keys(canvas).find((key) => key.startsWith('__reactFiber$'))
    let node = key && (Reflect.get(canvas, key) as Fiber | null)

    for (let i = 0; node && i < 100; i++, node = node.return) {
      const editor = node.memoizedProps?.value

      if (typeof editor?.getShape === 'function') return editor
    }

    throw new Error('Expected the canvas inside its editor provider.')
  })
}

export async function camera_rested(page: Page) {
  let was = ''
  const rests = async () => {
    const before = was
    const camera = await (await canvas_editor(page)).evaluate((editor) => editor.getCamera())
    was = [camera.x, camera.y, camera.z].map((n) => n.toFixed(3)).join()
    return was === before
  }
  await expect.poll(rests, { intervals: [120] }).toBe(true)
}
