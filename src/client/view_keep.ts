// Where a person was on a board is where the board opens for them next: the draw page keeps
// its camera on the device, by board, and takes it up again on a reload. A board opened here
// for the first time on bare paper, with the drawing elsewhere, shows the whole drawing instead.
// Only this page's own camera is kept: nothing is sent, and no other screen follows.

import { react, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { board_loading } from './board_loading'
import { camera_fit } from './surface_fit'
import { view_key, view_parse, type View } from './view_kept'

type Store = Pick<Storage, 'getItem' | 'setItem'>

const write_wait_ms = 300

function kept_read(storage: () => Store | null, key: string): View | null {
  try {
    return view_parse(storage()?.getItem(key) ?? null)
  } catch {
    return null
  }
}

// Take up the kept view, or wait for the drawing and show all of it. Then keep what the
// person moves to. A device that cannot keep it opens as it always did.
export function view_keep_install(
  editor: Editor,
  session: string,
  storage: () => Store | null = () => window.localStorage,
): () => void {
  assert(session.length > 0, 'a view belongs to a board')
  const key = view_key(session)
  const kept = kept_read(storage, key)
  const opened = editor.getCamera()
  const stops: (() => void)[] = []

  if (kept !== null) {
    const steps = editor.getCameraOptions().zoomSteps

    if (kept.z < steps[0]!) editor.setCameraOptions({ zoomSteps: [kept.z, ...steps] })

    editor.setCamera(kept, { immediate: true })
  } else {
    stops.push(first_fit_install(editor, opened))
  }

  let timer: ReturnType<typeof setTimeout> | null = null
  let held: View = editor.getCamera()
  const write = () => {
    timer = null
    const { x, y, z } = editor.getCamera()
    held = { x, y, z }

    try {
      storage()?.setItem(key, JSON.stringify({ x, y, z }))
    } catch {
      // A full or closed store keeps nothing: the board opens next as a new one does.
    }
  }
  stops.push(
    react('view kept', () => {
      const now = editor.getCamera()

      // The view a board opens on is not written again: with nothing kept it is nobody's
      // choice yet, and what was kept is kept already.
      if (now.x === held.x && now.y === held.y && now.z === held.z) return

      if (timer === null) timer = setTimeout(write, write_wait_ms)
    }),
  )
  const leaving = () => timer !== null && write()
  window.addEventListener('pagehide', leaving)
  return () => {
    window.removeEventListener('pagehide', leaving)

    if (timer !== null) {
      clearTimeout(timer)
      write()
    }

    for (const stop of stops) stop()
  }
}

// Once, when the whole drawing is here, the person has not yet moved, and none of it is in
// view: show all of it.
export function first_fit_install(editor: Editor, opened: View): () => void {
  const loading = board_loading(editor.store)
  let done = false
  const fit = () => {
    const now = editor.getCamera()
    if (now.x !== opened.x || now.y !== opened.y || now.z !== opened.z) return

    // A single visible shape settles the camera. Measuring the whole page
    // first sorts all its ids and lays out even the labels below the screen.
    const ids = editor.getCurrentPageShapeIds()
    if (!ids.size) return
    const view = editor.getViewportPageBounds()
    for (const id of ids) {
      const bounds = editor.getShapePageBounds(id)
      if (bounds && view.collides(bounds)) return
    }

    const box = editor.getCurrentPageBounds()
    assert(!box || (box.w >= 0 && box.h >= 0), 'a drawing has a size')
    if (box) camera_fit(editor, box)
  }

  // Only the drawing's arrival is watched. The drawing is looked at once, afterwards and
  // outside the watch: watched, every stroke after would have its bounds worked out again.
  return react('view first fit', () => {
    if (done) return
    if (loading?.whole.get() === false && loading.front() !== editor.getCurrentPageId()) return

    done = true
    queueMicrotask(fit)
  })
}
