// The keyboard a phone or an iPad draws on its screen. It covers the foot of the page without
// changing the page's size: the part of the page in sight grows shorter, and the browser may
// move that part up the page to keep the field being written in above the keyboard. A
// keyboard of the device's own leaves at most a bar of shortcuts over the foot.

// The least a keyboard drawn on the screen takes from the part in sight: less is a bar of
// shortcuts, or a browser's bars coming and going.
const drawn_keyboard_px_min = 150

// How much of the foot of the window a keyboard covers now, below the part in sight, in CSS
// pixels: what the chat lifts its field by.
export function keyboard_covered_px(): number {
  const viewport = window.visualViewport

  if (!viewport) return 0

  return Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)
}

// The tallest the part in sight has been at its width, in the page's own pixels: the page with
// no keyboard over it. A turn of the device begins it again.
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

// Whether the keys come from a keyboard drawn on the screen, as a phone's: on a touch screen,
// the part in sight is shorter than it is with no keyboard, by a keyboard's height. On 2026-12-10
// the iPhone moved the part in sight up the page for the field, so what lay below it was
// nothing, and its Return still sent: the part's height says it wherever it stands.
export function keyboard_drawn(): boolean {
  const viewport = window.visualViewport
  const coarse =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(any-pointer: coarse)').matches
      : typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches

  if (!viewport || !coarse) return false

  return viewport_seen(viewport) === 'drawn'
}

// Whether a keyboard currently occupies part of the window, either below the visible viewport
// or beneath one shifted up the page (where keyboard_covered_px() is zero).
export function keyboard_open(): boolean {
  if (keyboard_covered_px() > 0) return true

  const viewport = window.visualViewport
  if (!viewport) return false

  const scale = viewport.scale > 0 ? viewport.scale : 1
  if (window.innerHeight - viewport.height * scale >= drawn_keyboard_px_min) return true

  return keyboard_drawn()
}
