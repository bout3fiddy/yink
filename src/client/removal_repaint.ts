import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'

export const repaint_layer = 'opacity'

export type Frames = {
  request(run: () => void): number
  cancel(handle: number): void
}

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
