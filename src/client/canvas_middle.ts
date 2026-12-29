import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { sheet_query } from './chat_sheet'
import { motion_curve, motion_ms } from './motion'

type Camera = { readonly x: number; readonly y: number; readonly z: number }

export function camera_y_kept(y: number, was_h: number, now_h: number, z: number): number {
  assert(z > 0, 'a camera has a zoom')
  assert(was_h >= 0 && now_h >= 0, 'a canvas has a height')
  return y + (now_h - was_h) / 2 / z
}

export function canvas_middle_install(editor: Editor): () => void {
  const surface = editor.getContainer().closest<HTMLElement>('.surface')
  assert(surface !== null, 'the editor is on the surface')
  const sheet = window.matchMedia(sheet_query)
  let was = { w: surface.clientWidth, h: surface.clientHeight }

  let aim: { camera: Camera; until_ms: number } | null = null
  const ended = () => {
    aim = null
  }
  editor.on('stop-camera-animation', ended)
  const observer = new ResizeObserver(() => {
    const now = { w: surface.clientWidth, h: surface.clientHeight }

    if (now.w > 0 && now.h > 0) editor.updateViewportScreenBounds(editor.getContainer())

    const before = was
    was = now

    if (!sheet.matches || now.w !== before.w || now.h === before.h) return

    if (now.h === 0 || before.h === 0) return

    const going = aim !== null && performance.now() < aim.until_ms ? aim : null
    const { x, y, z }: Camera = going?.camera ?? editor.getCamera()
    const kept = { x, y: camera_y_kept(y, before.h, now.h, z), z }
    const ms = motion_ms('standard')
    editor.setCamera(kept, { animation: { duration: ms, easing: motion_curve() } })
    aim = { camera: kept, until_ms: performance.now() + ms }
  })
  observer.observe(surface)
  return () => {
    observer.disconnect()
    editor.off('stop-camera-animation', ended)
  }
}
