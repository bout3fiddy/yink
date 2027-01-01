import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { assert } from '../shared/assert'
import { pull_away, pull_fast_px_per_ms, pull_move, pull_start, type Pull } from './pull'

export const sheet_query = '(max-width: 720px) and (min-height: 481px)'

export const sheet_half_top = 0.46

export type SheetRest = 'half' | 'full'

export const sheet_lower_event = 'yink-sheet-lower'

const press_slop_px = 10

function strayed(start: Drag, event: { clientX: number }): boolean {
  return Math.abs(event.clientX - start.x) >= press_slop_px
}

const rest_ms = 50

export function sheet_after(top: number, height: number, speed: number): SheetRest | 'away' {
  assert(height > 0, 'a board has a height')
  assert(Number.isFinite(top) && Number.isFinite(speed), 'a pull is measured')
  const half = height * sheet_half_top

  if (pull_away(top - half, speed)) return 'away'

  if (speed <= -pull_fast_px_per_ms) return 'full'

  if (speed >= pull_fast_px_per_ms) return 'half'

  return top < half / 2 ? 'full' : 'half'
}

type Props = {
  rest: SheetRest
  rest_set: (rest: SheetRest) => void
  controls: string
  close: () => void
}

type Drag = {
  id: number; x: number; y: number; top: number; height: number; pull: Pull
  phase: 'testing' | 'dragging'
}

type Go = (after: SheetRest | 'away') => void

const drawer_of = (grip: HTMLElement) => {
  const found = grip.closest<HTMLElement>('.drawer')
  assert(found !== null, 'the grip belongs to the drawer')
  return found
}

const board_of = (node: HTMLElement) => {
  const found = node.closest<HTMLElement>('.board')
  assert(found !== null, 'the sheet belongs to a board')
  return found
}

function settle(drawer: HTMLElement) {
  drawer.removeAttribute('data-pulling')
  drawer.style.removeProperty('top')
}

function drag_begin(
  drawer: HTMLElement,
  id: number,
  x: number,
  y: number,
  at_ms: number,
): Drag {
  const board = board_of(drawer).getBoundingClientRect()
  assert(board.height > 0, 'the board the sheet is on has a height')
  return {
    id,
    x,
    y,
    top: drawer.getBoundingClientRect().top - board.top,
    height: board.height,
    pull: pull_start(y, at_ms),
    phase: 'testing',
  }
}

const drag_top = (drag: Drag, y: number) =>
  Math.max(0, Math.min(drag.height, drag.top + y - drag.y))

function drag_follow(drawer: HTMLElement, drag: Drag, y: number, at_ms: number) {
  drag.phase = 'dragging'
  drag.pull = pull_move(drag.pull, y, at_ms)
  drawer.setAttribute('data-pulling', 'true')
  drawer.style.top = `${drag_top(drag, y)}px`
}

function drag_end(drawer: HTMLElement, drag: Drag, y: number, at_ms: number) {
  assert(drag.phase === 'dragging', 'a sheet is let go once it has followed a finger')
  const still = at_ms - drag.pull.at_ms > rest_ms
  const after = sheet_after(drag_top(drag, y), drag.height, still ? 0 : drag.pull.speed)

  if (after !== 'away') settle(drawer)

  return after
}

function hold(node: HTMLElement, id: number) {
  try {
    node.setPointerCapture(id)
  } catch {
  }
}

function key_after(key: string, rest: SheetRest): SheetRest | 'away' | null {
  if (key === 'ArrowUp' || key === 'Home') return 'full'

  if (key === 'ArrowDown') return rest === 'full' ? 'half' : 'away'

  if (key === 'End') return 'away'

  if (key === 'Enter' || key === ' ') return rest === 'half' ? 'full' : 'half'

  return null
}

function use_grip_drag(
  rest: SheetRest,
  go: Go,
  grip_ref: RefObject<HTMLDivElement | null>,
) {
  const drag = useRef<Drag | null>(null)

  const track = (event: PointerEvent<HTMLDivElement>, end: boolean) => {
    const start = drag.current

    if (start?.id !== event.pointerId) return

    event.stopPropagation()
    const drawer = drawer_of(event.currentTarget)

    if (!end) {
      if (start.phase === 'testing') {
        if (strayed(start, event)) return void (drag.current = null)
        if (Math.abs(event.clientY - start.y) < press_slop_px) return
      }
      return drag_follow(drawer, start, event.clientY, event.timeStamp)
    }

    drag.current = null

    if (start.phase === 'testing') {
      if (!strayed(start, event)) go(rest === 'half' ? 'full' : 'half')
      return
    }

    go(drag_end(drawer, start, event.clientY, event.timeStamp))
  }

  function reset(grip: HTMLDivElement | null) {
    if (drag.current === null || grip === null) return
    drag.current = null
    settle(drawer_of(grip))
  }

  return {
    dragging: () => drag.current !== null,
    reset: () => reset(grip_ref.current),
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return

        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        const drawer = drawer_of(event.currentTarget)
        drag.current = drag_begin(
          drawer,
          event.pointerId,
          event.clientX,
          event.clientY,
          event.timeStamp,
        )
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => track(event, false),
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => track(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => {
        if (drag.current?.id !== event.pointerId) return

        drag.current = null
        settle(drawer_of(event.currentTarget))
      },
    },
  }
}

export function sheet_raised_by(dx: number, dy: number): boolean | null {
  assert(Number.isFinite(dx) && Number.isFinite(dy), 'a finger is measured')

  if (dx === 0 && dy === 0) return null

  return dy < 0 && -dy > Math.abs(dx)
}

function body_owns(target: EventTarget | null) {
  if (!(target instanceof Element)) return false

  if (target.closest('.sheet-edge, .bottom-sheet, .bottom-sheet__tint') !== null) return false

  const typing = target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])')
  return typing === null || !typing.contains(document.activeElement)
}

type BodyPress = { id: number; x: number; y: number; at_ms: number; drag: Drag | null }

type Sheet = {
  rest: () => SheetRest
  grip_held: () => boolean
  grip_reset: () => void
  go: () => Go
}

class BodyFinger {
  private press: BodyPress | null = null
  private raised = false

  constructor(
    private readonly drawer: HTMLElement,
    private readonly sheet: Sheet,
  ) {}

  down(event: globalThis.PointerEvent) {
    this.raised = false
    const free = this.press === null && event.isPrimary && event.pointerType !== 'mouse'
    const { rest, grip_held } = this.sheet

    if (!free || rest() !== 'half' || grip_held() || !body_owns(event.target)) return

    const { pointerId: id, clientX: x, clientY: y, timeStamp: at_ms } = event
    this.press = { id, x, y, at_ms, drag: null }
  }

  move(event: globalThis.PointerEvent) {
    const drag = this.decide(event.pointerId, event.clientX, event.clientY)

    if (drag !== null) drag_follow(this.drawer, drag, event.clientY, event.timeStamp)
  }

  up(event: globalThis.PointerEvent) {
    const press = this.press

    if (press?.id !== event.pointerId) return

    this.press = null

    if (press.drag === null) return

    const { clientY: y, timeStamp: at_ms } = event

    if (press.drag.phase === 'testing') drag_follow(this.drawer, press.drag, y, at_ms)

    this.sheet.go()(drag_end(this.drawer, press.drag, y, at_ms))
  }

  cancel(event: globalThis.PointerEvent) {
    if (this.press?.id !== event.pointerId) return

    this.end()
  }

  lost(event: globalThis.PointerEvent) {
    if (event.buttons !== 0 || this.press?.id !== event.pointerId) return

    this.end()
  }

  touch_move(event: TouchEvent) {
    const touch = event.changedTouches[0]

    if (this.press === null || touch === undefined || !event.cancelable) return

    if (this.decide(this.press.id, touch.clientX, touch.clientY) !== null) event.preventDefault()
  }

  click(event: Event) {
    if (!this.raised) return

    this.raised = false
    event.preventDefault()
    event.stopPropagation()
  }

  end() {
    const drag = this.press?.drag ?? null
    this.press = null

    if (drag !== null) settle(this.drawer)
  }

  private decide(id: number, x: number, y: number): Drag | null {
    const press = this.press

    if (press?.id !== id) return null

    if (press.drag !== null) return press.drag

    const raises = sheet_raised_by(x - press.x, y - press.y)

    if (raises !== true) {
      if (raises === false) this.press = null

      return null
    }

    press.drag = drag_begin(this.drawer, id, press.x, press.y, press.at_ms)
    this.raised = true
    hold(this.drawer, id)
    return press.drag
  }
}

function body_listen(drawer: HTMLElement, sheet: Sheet): () => void {
  const finger = new BodyFinger(drawer, sheet)
  const heard: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', (event: globalThis.PointerEvent) => finger.down(event)],
    ['pointermove', (event: globalThis.PointerEvent) => finger.move(event)],
    ['pointerup', (event: globalThis.PointerEvent) => finger.up(event)],
    ['pointercancel', (event: globalThis.PointerEvent) => finger.cancel(event)],
    ['lostpointercapture', (event: globalThis.PointerEvent) => finger.lost(event)],
    ['touchmove', (event: TouchEvent) => finger.touch_move(event), { passive: false }],
    ['click', (event: Event) => finger.click(event), { capture: true }],
  ]

  for (const [type, listener, options] of heard) {
    drawer.addEventListener(type, listener as EventListener, options)
  }

  const reset = () => {
    finger.end()
    sheet.grip_reset()
  }
  const lost: [EventTarget, string][] = [
    [window, 'pagehide'],
    [document, 'visibilitychange'],
  ]
  if (window.parent === window) lost.push([window, 'blur'])

  for (const [target, type] of lost) target.addEventListener(type, reset)

  return () => {
    finger.end()

    for (const [type, listener, options] of heard) {
      drawer.removeEventListener(type, listener as EventListener, options)
    }

    for (const [target, type] of lost) target.removeEventListener(type, reset)
  }
}

export function SheetEdge({ rest, rest_set, controls, close }: Props) {
  const grip = useRef<HTMLDivElement>(null)
  const go: Go = (after) => (after === 'away' ? close() : rest_set(after))
  const { dragging, reset, handlers } = use_grip_drag(rest, go, grip)

  const now = useRef({ rest, dragging, reset, go })
  now.current = { rest, dragging, reset, go }
  useEffect(() => {
    assert(grip.current !== null, 'the grip is on screen')
    return body_listen(drawer_of(grip.current), {
      rest: () => now.current.rest,
      grip_held: () => now.current.dragging(),
      grip_reset: () => now.current.reset(),
      go: () => now.current.go,
    })
  }, [])

  useEffect(() => {
    assert(grip.current !== null, 'the grip is on screen')
    const board = board_of(grip.current)
    const lower = () => now.current.go('half')
    board.addEventListener(sheet_lower_event, lower)
    return () => board.removeEventListener(sheet_lower_event, lower)
  }, [])

  useLayoutEffect(() => {
    assert(grip.current !== null, 'the grip is on screen')
    const board = board_of(grip.current)
    board.dataset.sheet = rest
    return () => {
      delete board.dataset.sheet
    }
  }, [rest])

  const key_down = (event: KeyboardEvent<HTMLDivElement>) => {
    const after = key_after(event.key, rest)

    if (after === null || dragging()) return

    event.preventDefault()
    event.stopPropagation()
    go(after)
  }

  return (
    <div
      ref={grip}
      className="sheet-edge"
      role="separator"
      tabIndex={0}
      aria-label="Chat height"
      aria-orientation="horizontal"
      aria-controls={controls}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={rest === 'full' ? 100 : Math.round((1 - sheet_half_top) * 100)}
      aria-valuetext={rest === 'full' ? 'The whole screen' : 'Half the screen'}
      {...handlers}
      onKeyDown={key_down}
    />
  )
}
