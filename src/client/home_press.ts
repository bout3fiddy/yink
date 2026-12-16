// A press on the picture of Home, before the app behind it is running (home_snapshot.ts). It is
// held, and given to the app once Home is the app's own: the two stand alike, so the same place
// holds the same thing. Only the last press counts, as a person presses again what did nothing.

type Place = { readonly x: number; readonly y: number }

// Longer than this after it was made, a press would be a surprise.
const press_held_ms = 3000

let held: (Place & { readonly at_ms: number }) | null = null
let stop: (() => void) | null = null

export function press_fresh(made_ms: number, now_ms: number): boolean {
  return now_ms - made_ms <= press_held_ms
}

export function home_press_hold(): void {
  if (stop !== null) return

  const press = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    held = { x: event.clientX, y: event.clientY, at_ms: performance.now() }
  }
  window.addEventListener('click', press, { capture: true })
  stop = () => window.removeEventListener('click', press, { capture: true })
}

export function home_press_give(): void {
  stop?.()
  stop = null
  const press = held
  held = null
  if (press === null || !press_fresh(press.at_ms, performance.now())) return

  const at = document.elementFromPoint(press.x, press.y)
  if (at instanceof HTMLElement) at.click()
  else at?.closest<HTMLElement>('a, button')?.click()
}
