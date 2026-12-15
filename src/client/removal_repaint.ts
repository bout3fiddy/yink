// iPad Safari can leave part of a removed stroke on screen: after Undo the record and its nodes
// are gone, a rectangle of the ink is cleared and the rest stays painted until something else
// makes the page paint. Do not wait for that. Once the nodes have left, put the canvas on a
// layer of its own for one frame and take it off again: the browser must paint all of it both
// times, from the page as it is. Nothing is hidden, read or laid out, and no record changes.
//
// Only that browser is asked to: desktop WebKit and Chromium clear the ink themselves, and
// painting a surviving stroke again there moves its antialiasing for nothing.

import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'

// A layer without a transform: positions inside the canvas are measured as before.
export const repaint_layer = 'opacity'

export type Frames = {
  request(run: () => void): number
  cancel(handle: number): void
}

// Only WebKit on iPadOS and iOS knows the touch callout, whatever the address bar claims.
export function touch_webkit(): boolean {
  return typeof CSS !== 'undefined' && CSS.supports('-webkit-touch-callout', 'none')
}

const browser_frames: Frames = {
  request: (run) => requestAnimationFrame(run),
  cancel: (handle) => cancelAnimationFrame(handle),
}

type Paint =
  | { phase: 'idle' | 'disposed' }
  | { phase: 'pending' | 'promoted'; frame: number }

// One repaint at a time: shapes removed while one is pending are covered by it, because the
// layer goes on a frame after the removal that asked for it.
export function removal_repaint_install(
  editor: Pick<Editor, 'getContainer' | 'store'>,
  affected = touch_webkit(),
  frames = browser_frames,
): () => void {
  if (!affected) return () => {}

  const canvas = editor.getContainer()
  let paint: Paint = { phase: 'idle' }
  const release = () => {
    if (paint.phase !== 'promoted') return
    canvas.style.willChange = ''
    paint = { phase: 'idle' }
  }
  const promote = () => {
    if (paint.phase !== 'pending') return
    canvas.style.willChange = repaint_layer
    paint = { phase: 'promoted', frame: frames.request(release) }
  }
  const stop = editor.store.listen(
    ({ changes }) => {
      if (paint.phase !== 'idle') return

      for (const id in changes.removed) {
        if (!id.startsWith('shape:')) continue

        paint = { phase: 'pending', frame: frames.request(promote) }
        return
      }
    },
    { source: 'all', scope: 'document' },
  )
  assert(canvas.style.willChange === '', 'the canvas starts on the page’s own layer')

  return () => {
    stop()

    if ('frame' in paint) frames.cancel(paint.frame)
    if (paint.phase === 'promoted') canvas.style.willChange = ''
    paint = { phase: 'disposed' }
  }
}
