import { react, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { arrival_watch, board_loading } from './board_loading'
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
    }
  }
  stops.push(
    react('view kept', () => {
      const now = editor.getCamera()

      if (now.x === held.x && now.y === held.y && now.z === held.z) return

      if (timer === null) timer = setTimeout(write, write_wait_ms)
    }),
  )
  const leaving = () => {
    if (timer === null) return

    clearTimeout(timer)
    write()
  }
  window.addEventListener('pagehide', leaving)
  return () => {
    window.removeEventListener('pagehide', leaving)

    leaving()

    for (const stop of stops) stop()
  }
}

export function first_fit_install(editor: Editor, opened: View): () => void {
  const loading = board_loading(editor.store)
  const fit = () => {
    const now = editor.getCamera()
    if (now.x !== opened.x || now.y !== opened.y || now.z !== opened.z) return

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

  return arrival_watch(
    () => loading?.whole.get() !== false || loading.front() === editor.getCurrentPageId(),
    fit,
  )
}
