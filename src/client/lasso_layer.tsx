// What the lasso shows: its live green stroke, the trails it leaves fading, and an evergreen
// outline over the shapes it would pick. Nothing here is written to the drawing.

import './lasso.css'
import { useEffect } from 'react'
import { useEditor, useValue, type Editor } from 'tldraw'
import { lasso_attach, type Lasso } from './lasso'
import { outline_path, outlines_of, polyline_path } from './talk_shapes'
import type { TalkTake } from './talk_take'

function layer_read(editor: Editor, lasso: Lasso) {
  const active = lasso.active.get()
  const trails = lasso.trails.get()
  const preview = lasso.preview.get()

  if (active.length === 0 && trails.length === 0 && preview.length === 0) return null

  const place = (point: { x: number; y: number }) => editor.pageToViewport(point)
  const zoom = editor.getZoomLevel()
  return {
    active_d: active.length > 0 ? polyline_path(active, place) : '',
    trails: trails.map((trail) => ({ id: trail.id, d: polyline_path(trail.points, place) })),
    outlines: outlines_of(editor, preview).map((outline) => ({
      d: outline_path(outline, place),
      width: outline.width * zoom + 1.5,
    })),
  }
}

export function LassoLayer({ lasso, take }: { lasso: Lasso; take: TalkTake }) {
  const editor = useEditor()
  useEffect(() => {
    lasso.bind_take(take)
    return lasso_attach(editor, lasso)
  }, [editor, lasso, take])

  const shown = useValue('lasso overlay', () => layer_read(editor, lasso), [editor, lasso])

  if (shown === null) return null

  return (
    <svg className="lasso-layer" aria-hidden="true">
      {shown.outlines.map((outline, index) => (
        <path
          key={index}
          className="lasso-layer__outline"
          d={outline.d}
          strokeWidth={outline.width}
        />
      ))}
      {shown.trails.map((trail) => (
        <path
          key={trail.id}
          className="lasso-layer__trail"
          d={trail.d}
          onAnimationEnd={() => lasso.trail_faded(trail.id)}
        />
      ))}
      {shown.active_d !== '' && <path className="lasso-layer__active" d={shown.active_d} />}
    </svg>
  )
}
