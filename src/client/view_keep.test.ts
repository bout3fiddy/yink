import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { first_fit_install } from './view_keep'

for (const state of ['visible', 'moved', 'empty', 'elsewhere']) {
  test('a first fit measures only what matters when ' + state, async () => {
    const opened = { x: 0, y: 0, z: 1 }
    const ids = new Set(Array.from({ length: state === 'empty' ? 0 : 680 }, (_, i) => i))
    let pages = 0
    let shapes = 0
    const editor = {
      store: {},
      getCamera: () => state === 'moved' ? { ...opened, x: 5 } : opened,
      getCurrentPageShapeIds: () => ids,
      getShapePageBounds: () => { shapes++; return {} },
      getViewportPageBounds: () => ({ collides: () => state === 'visible' }),
      getCurrentPageBounds: () => { pages++; return undefined },
    } as unknown as Editor
    const stop = first_fit_install(editor, opened)
    await Promise.resolve()
    stop()
    expect(pages).toBe(state === 'elsewhere' ? 1 : 0)
    expect(shapes).toBe(state === 'visible' ? 1 : state === 'elsewhere' ? ids.size : 0)
  })
}
