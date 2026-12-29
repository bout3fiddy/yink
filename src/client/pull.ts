export const pull_far_px = 96
const pull_slop_px = 10
export const pull_fast_px_per_ms = 0.5

export type Pull = { at: number; at_ms: number; speed: number }

export const pull_start = (at: number, at_ms: number): Pull => ({ at, at_ms, speed: 0 })

export function pull_move(pull: Pull, at: number, at_ms: number): Pull {
  const ms = Math.max(1, at_ms - pull.at_ms)
  const speed = (at - pull.at) / ms
  return { at, at_ms, speed: pull.speed * 0.4 + speed * 0.6 }
}

export const pull_away = (away: number, speed: number) =>
  away >= pull_far_px || (away > 12 && speed >= pull_fast_px_per_ms)

export function pull_show(node: HTMLElement, away: number | null, way: 1 | -1 = 1) {
  if (away === null) {
    node.removeAttribute('data-pulling')
    node.style.removeProperty('--pull')
    return
  }

  node.setAttribute('data-pulling', 'true')
  node.style.setProperty('--pull', `${way * Math.max(0, away)}px`)
}

export function pull_listen(
  node: HTMLElement,
  way: 1 | -1,
  away: () => void,
  held: () => boolean,
): () => void {
  const finger = new Finger(node, way, away, held)
  const heard: [string, EventListener, AddEventListenerOptions?][] = [
    ['pointerdown', (event) => finger.down(event as PointerEvent)],
    ['pointermove', (event) => finger.move(event as PointerEvent)],
    ['pointerup', (event) => finger.up(event as PointerEvent)],
    ['pointercancel', (event) => finger.cancel(event as PointerEvent)],
    ['lostpointercapture', (event) => finger.lost(event as PointerEvent)],
    ['click', (event) => finger.click(event), { capture: true }],
  ]

  for (const [type, listener, options] of heard) node.addEventListener(type, listener, options)

  const reset = () => finger.reset()
  const page: [EventTarget, string, EventListener][] = []
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    page.push([window, 'pagehide', reset], [document, 'visibilitychange', reset])
    if (window.parent === window) page.push([window, 'blur', reset])
  }
  for (const [target, type, listener] of page) target.addEventListener(type, listener)

  return () => {
    for (const [type, listener, options] of heard) node.removeEventListener(type, listener, options)
    for (const [target, type, listener] of page) target.removeEventListener(type, listener)
  }
}

class Finger {
  private state:
    | { phase: 'idle' | 'consumed' }
    | { phase: 'testing'; id: number; x: number; y: number; at_ms: number }
    | { phase: 'pulling'; id: number; x: number; pull: Pull } = { phase: 'idle' }

  constructor(
    private readonly node: HTMLElement,
    private readonly way: 1 | -1,
    private readonly away: () => void,
    private readonly held: () => boolean,
  ) {}

  private along(event: PointerEvent, press: { x: number }) {
    return this.way * (event.clientX - press.x)
  }

  down(event: PointerEvent) {
    if ('id' in this.state || !event.isPrimary || event.pointerType === 'mouse') return

    this.state = {
      phase: 'testing',
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      at_ms: event.timeStamp,
    }
  }

  move(event: PointerEvent) {
    let press = this.state
    if (!('id' in press) || press.id !== event.pointerId) return

    if (press.phase === 'testing') {
      const side = this.along(event, press)
      const up = Math.abs(event.clientY - press.y)
      if (this.held() || side < -pull_slop_px || up > pull_slop_px * 2) {
        this.state = { phase: 'idle' }
        return
      }
      if (side < pull_slop_px || side < up * 1.2) return
      const pull = pull_start(this.way * press.x, press.at_ms)
      press = { phase: 'pulling', id: press.id, x: press.x, pull }
      this.state = press
      this.hold(event.pointerId)
    }

    press.pull = pull_move(press.pull, this.way * event.clientX, event.timeStamp)
    pull_show(this.node, this.along(event, press) - pull_slop_px, this.way)
  }

  up(event: PointerEvent) {
    this.finish(event, true)
  }

  cancel(event: PointerEvent) {
    this.finish(event, false)
  }

  private finish(event: PointerEvent, commit: boolean) {
    const press = this.state
    if (!('id' in press) || press.id !== event.pointerId) return
    this.state = { phase: 'idle' }
    if (press.phase !== 'pulling') return

    this.state = { phase: 'consumed' }
    const distance = this.along(event, press) - pull_slop_px
    if (commit && pull_away(distance, press.pull.speed)) return this.away()
    pull_show(this.node, null)
  }

  click(event: Event) {
    if (this.state.phase !== 'consumed') return

    this.state = { phase: 'idle' }
    event.preventDefault()
    event.stopPropagation()
  }

  lost(event: PointerEvent) {
    if (event.buttons === 0) this.cancel(event)
  }

  reset() {
    if (!('id' in this.state)) return
    if (this.state.phase === 'pulling') pull_show(this.node, null)
    this.state = { phase: 'idle' }
  }

  private hold(id: number) {
    try {
      this.node.setPointerCapture(id)
    } catch {
    }
  }
}
