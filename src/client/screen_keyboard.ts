const drawn_keyboard_px_min = 150

export function keyboard_covered_px(): number {
  const viewport = window.visualViewport

  if (!viewport) return 0

  return Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)
}

type View = Pick<VisualViewport, 'width' | 'height' | 'scale'>

export function keyboard_monitor() {
  let width = 0
  let tallest = 0
  return (viewport: View) => {
    const next = Math.round(viewport.width * viewport.scale)
    const height = viewport.height * viewport.scale
    if (next !== width) {
      width = next
      tallest = height
    } else tallest = Math.max(tallest, height)

    return tallest - height >= drawn_keyboard_px_min ? 'drawn' : 'clear'
  }
}

const viewport_seen = keyboard_monitor()

if (typeof window !== 'undefined' && window.visualViewport) {
  const viewport = window.visualViewport
  viewport_seen(viewport)
  viewport.addEventListener('resize', () => viewport_seen(viewport))
}

export function keyboard_drawn(): boolean {
  const viewport = window.visualViewport
  const coarse =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(any-pointer: coarse)').matches
      : typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches

  if (!viewport || !coarse) return false

  return viewport_seen(viewport) === 'drawn'
}

export function keyboard_open(): boolean {
  if (keyboard_covered_px() > 0) return true

  const viewport = window.visualViewport
  if (!viewport) return false

  const scale = viewport.scale > 0 ? viewport.scale : 1
  if (window.innerHeight - viewport.height * scale >= drawn_keyboard_px_min) return true

  return keyboard_drawn()
}
