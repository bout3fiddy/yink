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
import { motion_curve, motion_ms } from './motion'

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

// The board's own clock, as the page reads it now.
export function board_clock(): Clock {
  return { open_ms: motion_ms('open'), ease: motion_curve() }
}

// Where the path is a length `s` along it, measured as van Wijk and Nuij measure it.
type Along = { readonly length: number; readonly at: (s: number) => View }

const log_max_w = Math.log(Number.MAX_VALUE)
const log_min_w = Math.log(Number.MIN_VALUE)

function log_cosh(value: number): number {
  const size = Math.abs(value)
  if (size < 1) return Math.log(Math.cosh(size))
  return size - Math.LN2 + Math.log1p(Math.exp(-2 * size))
}

function log_sinh(value: number): number {
  if (value < 1) return Math.log(Math.sinh(value))
  return value - Math.LN2 + Math.log1p(-Math.exp(-2 * value))
}

function linear_path(from: View, to: View): Along {
  const at = (s: number) => {
    const part = Math.min(1, Math.max(0, s))
    return {
      x: from.x * (1 - part) + to.x * part,
      y: from.y * (1 - part) + to.y * part,
      w: from.w * (1 - part) + to.w * part,
    }
  }
  return { length: 1, at }
}

// Only zooming: the middle stays, and the width changes by the same factor each step.
function zoom_only(from: View, to: View): Along {
  assert(from.w > 0 && to.w > 0, 'a view has a width')
  const log_from = Math.log(from.w)
  const log_to = Math.log(to.w)
  const ratio = log_to - log_from
  const length = Math.abs(ratio) / rho
  const part = (s: number) => (length === 0 ? 1 : s / length)
  const at = (s: number) => {
    const p = part(s)
    const log_w = log_from + ratio * p
    const w = ratio === 0
      ? from.w
      : Math.exp(Math.min(log_max_w, Math.max(log_min_w, log_w)))
    return {
      x: from.x * (1 - p) + to.x * p,
      y: from.y * (1 - p) + to.y * p,
      w,
    }
  }
  assert(Number.isFinite(length) && length >= 0, 'a path has a length')
  return { length, at }
}

function zoom_and_pan(from: View, to: View, apart: number): Along {
  assert(from.w > 0 && to.w > 0 && apart > 0, 'a glide goes somewhere')
  const r2 = rho * rho
  const scale = Math.max(from.w, to.w, apart)
  const w0 = from.w / scale
  const w1 = to.w / scale
  const unit = apart / scale
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * unit * unit) / (2 * w0 * r2 * unit)
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * unit * unit) / (2 * w1 * r2 * unit)
  const r0 = -Math.asinh(b0)
  const r1 = -Math.asinh(b1)
  const length = (r1 - r0) / rho
  if (!Number.isFinite(length) || length < 0) return linear_path(from, to)
  const log_from_w = Math.log(from.w)
  const at = (s: number) => {
    const a = rho * s
    const log_u = log_from_w - Math.log(r2 * apart) + log_sinh(a) - log_cosh(a + r0)
    const u = Math.min(1, Math.max(0, Math.exp(log_u)))
    const log_w = log_from_w + log_cosh(r0) - log_cosh(a + r0)
    const w = Math.exp(Math.min(log_max_w, Math.max(log_min_w, log_w)))
    return {
      x: from.x * (1 - u) + to.x * u,
      y: from.y * (1 - u) + to.y * u,
      w,
    }
  }
  return { length, at }
}

// The way from one view to another, eased over its time by the clock's curve, and exactly at
// either end.
export function glide_path(from: View, to: View, clock: Clock): Path {
  assert(from.w > 0 && to.w > 0, 'a view has a width')
  assert([from.w, to.w].every(Number.isFinite), 'a view has a width')
  assert([from.x, from.y, to.x, to.y].every(Number.isFinite), 'a view lies on the page')
  assert(clock.open_ms >= 0, 'a glide takes a time')
  const apart = Math.hypot(to.x - from.x, to.y - from.y)
  const near = apart <= 1e-6 * Math.max(from.w, to.w)
  const along = !Number.isFinite(apart)
    ? linear_path(from, to)
    : near
      ? zoom_only(from, to)
      : zoom_and_pan(from, to, apart)
  const openings = Math.min(glide_openings_max, 1 + along.length * glide_share_per_length)
  const at = (t: number) =>
    t <= 0 ? from : t >= 1 ? to : along.at(along.length * clock.ease(t))
  return { ms: clock.open_ms * openings, at }
}

const glides = new WeakMap<Editor, () => void>()

// Brings this screen's camera to `to`, gliding by the board's clock, or `clock`.
export function camera_glide(editor: Editor, to: VecLike, clock = board_clock()): void {
  assert(to.z !== undefined && Number.isFinite(to.z) && to.z > 0, 'a camera has a zoom')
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
  const from_view = view_of(editor.getCamera())
  const to_view = view_of(target)
  const views = [from_view.x, from_view.y, from_view.w, to_view.x, to_view.y, to_view.w]

  if (!views.every(Number.isFinite)) return

  const path = glide_path(from_view, to_view, clock)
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
