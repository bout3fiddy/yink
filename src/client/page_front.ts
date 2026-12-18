// The page comes to the front, on this device only. One this device has never looked at shows
// its whole drawing.

import type { Editor, TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import { camera_fit } from './surface_fit'

export function page_front(editor: Editor, page: TLPageId) {
  assert(editor.getPage(page) !== undefined, 'a page chosen is a page of the board')
  editor.setCurrentPage(page)
  const camera = editor.getCamera()
  const untouched = camera.x === 0 && camera.y === 0 && camera.z === 1
  const box = editor.getCurrentPageBounds()

  if (untouched && box) camera_fit(editor, box)

  assert(editor.getCurrentPageId() === page, 'the page chosen is in front')
}
