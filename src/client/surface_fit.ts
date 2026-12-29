import { Box, Vec, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { camera_glide } from './view_glide'

export const fit_inset_px = 160

const fit_zoom_max = 1

const zoom_floor_tldraw = 0.05

export function camera_fit(editor: Editor, box: Box, filled = false): void {
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return
  assert(box.w >= 0 && box.h >= 0, 'a box has a size')
  editor.updateViewportScreenBounds(editor.getContainer())
  const viewport = editor.getViewportScreenBounds()
  const container = editor.getContainer().getBoundingClientRect()
  assert(Math.abs(viewport.w - Math.max(1, container.width)) <= 1, 'the fit sees the canvas size')
  const room_w = Math.max(1, viewport.w - fit_inset_px)
  const room_h = Math.max(1, viewport.h - fit_inset_px)
  const zoom_needed = Math.min(room_w / Math.max(1, box.w), room_h / Math.max(1, box.h))
  const steps = editor.getCameraOptions().zoomSteps.filter((step) => step >= zoom_floor_tldraw)
  assert(steps.length > 0, 'the camera has zoom steps')

  if (zoom_needed < steps[0]!) editor.setCameraOptions({ zoomSteps: [zoom_needed, ...steps] })

  const zooms = editor.getCameraOptions().zoomSteps
  const base = editor.getBaseZoom()
  const zoom = Math.min(
    filled ? Number.POSITIVE_INFINITY : fit_zoom_max,
    Math.max(zooms[0]! * base, Math.min(zooms.at(-1)! * base, zoom_needed)),
  )
  if (!(zoom > 0) || !Number.isFinite(zoom)) return
  const x = -box.x + (viewport.w - box.w * zoom) / 2 / zoom
  const y = -box.y + (viewport.h - box.h * zoom) / 2 / zoom
  if (![x, y].every(Number.isFinite)) return
  camera_glide(editor, new Vec(x, y, zoom))
}
