import type { Editor, TLShapeId } from 'tldraw'

const ink_types: ReadonlySet<string> = new Set(['draw', 'highlight'])

function ink(editor: Editor, id: TLShapeId): boolean {
  let strokes = 0

  for (const each of editor.getShapeAndDescendantIds([id])) {
    const shape = editor.getShape(each)

    if (shape === undefined || 'script' in shape.meta) return false

    if (shape.type === 'group') continue

    if (!ink_types.has(shape.type)) return false

    strokes += 1
  }

  return strokes > 0
}

type Rub = {
  held: Set<TLShapeId>
  phase: 'idle' | 'rubbing' | 'deferred' | 'ink' | 'restoring'
}

const rubs = new WeakMap<Editor, Rub>()

export function eraser_ink_first_install(editor: Editor): () => void {
  const rub: Rub = { held: new Set(), phase: 'idle' }
  rubs.set(editor, rub)
  const stop = editor.sideEffects.registerBeforeChangeHandler(
    'instance_page_state',
    (prev, next) => {
      const marked = next.erasingShapeIds

      if (rub.phase === 'restoring' || marked === prev.erasingShapeIds) return next
      if (marked.length === 0) return next

      const inked = marked.filter((id) => ink(editor, id))

      rub.phase = inked.length ? 'ink' : 'deferred'
      if (inked.length === marked.length) return next

      for (const id of marked) if (!inked.includes(id)) rub.held.add(id)

      return { ...next, erasingShapeIds: inked }
    },
  )
  return () => {
    stop()
    rubs.delete(editor)
  }
}

export function eraser_rub_start(editor: Editor) {
  const rub = rubs.get(editor)
  if (!rub) return
  rub.held.clear()
  rub.phase = 'rubbing'
}

export function eraser_rub_lift(editor: Editor) {
  const rub = rubs.get(editor)

  if (!rub || rub.phase === 'idle' || rub.phase === 'restoring') return
  rub.phase = 'idle'

  const held = [...rub.held].filter((id) => editor.getShape(id) !== undefined)
  rub.held.clear()

  if (held.length === 0 || editor.getErasingShapeIds().length > 0) return

  rub.phase = 'restoring'

  try {
    editor.setErasingShapes(held)
  } finally {
    rub.phase = 'idle'
  }
}
