// Going somewhere on the canvas is one glide: the view pulls back as far as the way needs,
// travels and settles, so the person sees where they went and where from. A place far off
// pulls back further, and takes longer. The path is van Wijk and Nuij's smooth zoom and pan
// ("Smooth and efficient zooming and panning", 2003), the one d3's interpolateZoom takes; it
// keeps the board's time and curve for an opening (`motion.tsx`).
//
// A touch on the canvas, or any other move of the camera, ends a glide where it is. Where the
// person asked for less motion, the board's times are nothing and the view is simply there.

import { Vec, type Editor, type VecLike } from 'tldraw'
import { assert } from '../shared/assert'
import { motion_ease, motion_ms } from './motion'

// A view by the page point at its middle and how wide it is on the page.
export type View = { readonly x: number; readonly y: number; readonly w: number }
export type Path = { readonly ms: number; readonly at: (t: number) => View }

// How a glide is timed: the board's time for an opening, and its curve for what arrives.
export type Clock = { readonly open_ms: number; readonly ease: (t: number) => number }

// How far a glide leans on zooming out to travel: √2, as d3 has it.
const rho = Math.SQRT2

// A glide takes an opening's time, and as much again as this share of it for each length of
// its way, up to so many openings' time in all.
const glide_share_per_length = 0.65
const glide_openings_max = 2.5

// The board's curve for what arrives, or for what leaves, as a function of time from 0 to 1. It
// is read off a motion that never plays, so what is moved a frame at a time, as a camera, eases
// as everything else on the board does.
export function motion_curve(away = false): (t: number) => number {
  const timing = { duration: 1000, easing: motion_ease(away), fill: 'both' as const }
  const curve = new KeyframeEffect(null, null, timing)
  const clock = new Animation(curve)
  return (t) => {
    clock.currentTime = 1000 * Math.min(1, Math.max(0, t))
    return curve.getComputedTiming().progress ?? t
  }
}

// The board's own clock, as the page reads it now.
export function board_clock(): Clock {
  return { open_ms: motion_ms('open'), ease: motion_curve() }
}

// Where the path is a length `s` along it, measured as van Wijk and Nuij measure it.
type Along = { readonly length: number; readonly at: (s: number) => View }

// Only zooming: the middle stays, and the width changes by the same factor each step.
function zoom_only(from: View, to: View): Along {
  assert(from.w > 0 && to.w > 0, 'a view has a width')
  const ratio = Math.log(to.w / from.w)
  const length = Math.abs(ratio) / rho
  const part = (s: number) => (length === 0 ? 1 : s / length)
  const at = (s: number) => ({
    x: from.x + (to.x - from.x) * part(s),
    y: from.y + (to.y - from.y) * part(s),
    w: from.w * Math.exp(ratio * part(s)),
  })
  assert(length >= 0, 'a path has a length')
  return { length, at }
}

function zoom_and_pan(from: View, to: View, apart: number): Along {
  assert(from.w > 0 && to.w > 0 && apart > 0, 'a glide goes somewhere')
  const [w0, w1, r2] = [from.w, to.w, rho * rho]
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * apart * apart) / (2 * w0 * r2 * apart)
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * apart * apart) / (2 * w1 * r2 * apart)
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0)
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
  const length = (r1 - r0) / rho
  assert(Number.isFinite(length) && length >= 0, 'a glide has a length')
  const at = (s: number) => {
    const u = (w0 / (r2 * apart)) * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0))
    return {
      x: from.x + (to.x - from.x) * u,
      y: from.y + (to.y - from.y) * u,
      w: (w0 * Math.cosh(r0)) / Math.cosh(rho * s + r0),
    }
  }
  return { length, at }
}

// The way from one view to another, eased over its time by the clock's curve, and exactly at
// either end.
export function glide_path(from: View, to: View, clock: Clock): Path {
  assert(from.w > 0 && to.w > 0, 'a view has a width')
  assert([from.x, from.y, to.x, to.y].every(Number.isFinite), 'a view lies on the page')
  assert(clock.open_ms >= 0, 'a glide takes a time')
  const apart = Math.hypot(to.x - from.x, to.y - from.y)
  const near = apart <= 1e-6 * Math.max(from.w, to.w)
  const along = near ? zoom_only(from, to) : zoom_and_pan(from, to, apart)
  const openings = Math.min(glide_openings_max, 1 + along.length * glide_share_per_length)
  const at = (t: number) =>
    t <= 0 ? from : t >= 1 ? to : along.at(along.length * clock.ease(t))
  return { ms: clock.open_ms * openings, at }
}

const glides = new WeakMap<Editor, () => void>()

// Brings this screen's camera to `to`, gliding by the board's clock, or `clock`.
export function camera_glide(editor: Editor, to: VecLike, clock = board_clock()): void {
  assert(to.z !== undefined && to.z > 0, 'a camera has a zoom')
  assert([to.x, to.y].every(Number.isFinite), 'a camera lies on the page')
  glides.get(editor)?.()
  const target = new Vec(to.x, to.y, to.z)

  if (clock.open_ms === 0) {
    editor.setCamera(target)
    return
  }

  const { w: pane_w, h: pane_h } = editor.getViewportScreenBounds()
  const view_of = ({ x, y, z }: VecLike) => ({
    x: pane_w / 2 / z! - x,
    y: pane_h / 2 / z! - y,
    w: pane_w / z!,
  })
  const camera_of = (view: View) => {
    const z = pane_w / view.w
    return new Vec(pane_w / 2 / z - view.x, pane_h / 2 / z - view.y, z)
  }
  const path = glide_path(view_of(editor.getCamera()), view_of(target), clock)
  let elapsed_ms = 0
  let phase: 'gliding' | 'applying' | 'ended' = 'gliding'
  const end = () => {
    if (phase === 'ended') return

    phase = 'ended'
    editor.off('tick', step)
    editor.off('stop-camera-animation', stopped)
    glides.delete(editor)
  }
  // Setting the camera says every animation stops, this one's own steps among them.
  const stopped = () => {
    if (phase === 'gliding') end()
  }
  const step = (ms: number) => {
    if (phase !== 'gliding') return

    elapsed_ms += ms
    const t = Math.min(1, elapsed_ms / path.ms)
    phase = 'applying'
    editor.setCamera(t >= 1 ? target : camera_of(path.at(t)))
    if (glides.get(editor) !== end) return
    phase = 'gliding'

    if (t >= 1) end()
  }
  editor.on('tick', step)
  editor.on('stop-camera-animation', stopped)
  glides.set(editor, end)
}
