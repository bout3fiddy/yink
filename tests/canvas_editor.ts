import { expect, type Page } from '@playwright/test'
import type { Editor } from 'tldraw'

// The canvas the editor draws. Until the editor exists and the page's fonts are in, tldraw keeps
// the canvas's place with a bare `.tl-canvas` that has no editor above it (TldrawEditor's
// loading branch), so a page is open on the canvas only when this one is there. Only the editor's
// own canvas carries tldraw's test id.
export function editor_canvas(page: Page) {
  return page.locator('.surface .tl-canvas[data-testid="canvas"]')
}

// The canvas's own, not tldraw's copy of its shapes in a picture being drawn of the page (the
// stage's image, a page's thumbnail, a crop). The copy sits in the editor's container for as
// long as the picture takes and a moment after, `inert` but matched by any locator; a block's
// face is copied whole. Shapes drawn as SVG are copied without their classes.
export const canvas_only = ':not(.tldraw-svg-export *)'

// Read the mounted editor context like React DevTools. Never expose an editor from production.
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

// Going somewhere glides (`view_glide.ts`), so a place is measured once the camera rests.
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
