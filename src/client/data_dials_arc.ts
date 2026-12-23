// The arcs of a dial: three quarters of a ring, whole or cut into equal steps, with what is left
// told apart from what is gone.

export type DialArc = { readonly path: string; readonly full: boolean }

export const dial_steps_max = 24
const sweep = 270
const from = 135
const step_gap = 5

function point(size: number, radius: number, degrees: number): string {
  const angle = (degrees * Math.PI) / 180
  const x = size / 2 + radius * Math.cos(angle)
  const y = size / 2 + radius * Math.sin(angle)
  return `${x.toFixed(2)} ${y.toFixed(2)}`
}

function arc(size: number, radius: number, start: number, end: number): string {
  const large = end - start > 180 ? 1 : 0
  const to = point(size, radius, end)
  return `M ${point(size, radius, start)} A ${radius} ${radius} 0 ${large} 1 ${to}`
}

// The track first, then what fills it. With steps, one arc for each, in order.
export function dial_arcs(size: number, radius: number, ratio: number, steps: number): DialArc[] {
  const kept = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  const count = Math.max(0, Math.min(dial_steps_max, Math.floor(steps)))
  if (count < 2) {
    const track = { path: arc(size, radius, from, from + sweep), full: false }
    if (kept === 0) return [track]
    return [track, { path: arc(size, radius, from, from + sweep * kept), full: true }]
  }
  const each = (sweep - step_gap * (count - 1)) / count
  return Array.from({ length: count }, (_, index) => {
    const start = from + index * (each + step_gap)
    return { path: arc(size, radius, start, start + each), full: index < Math.round(kept * count) }
  })
}
