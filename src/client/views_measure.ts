import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { after_paint } from './after_paint'

const slice_ms = 6

type Labels = Map<string, HTMLElement>
const active = new WeakMap<object, Labels>()

export function view_labels(editor: object) {
  return active.get(editor)
}

export type Slices = {
  now_ms(): number
  later(run: () => void): () => void
}

const browser_slices: Slices = { now_ms: () => performance.now(), later: after_paint }

export function views_measure(
  editor: Pick<Editor, 'getCurrentPageShapeIds' | 'getShapePageBounds'>,
  slices = browser_slices,
): () => void {
  const ids = [...editor.getCurrentPageShapeIds()]
  const labels: Labels = new Map()
  let next = 0
  let cancel = () => {}
  const slice = () => {
    assert(next <= ids.length, 'a page is measured once')
    const end_ms = slices.now_ms() + slice_ms
    assert(!active.has(editor), 'only one slice can measure this editor at a time')
    let scheduled = false
    active.set(editor, labels)
    try {
      do {
        const id = ids[next++]
        if (id !== undefined) editor.getShapePageBounds(id)
      } while (next < ids.length && slices.now_ms() < end_ms)
      if (next < ids.length) {
        cancel = slices.later(slice)
        scheduled = true
      }
    } finally {
      active.delete(editor)
      if (!scheduled) labels.clear()
    }
  }
  cancel = slices.later(slice)
  return () => {
    cancel()
    labels.clear()
  }
}
