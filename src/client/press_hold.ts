// A button that does a second thing when it is held. A press is a tap until it has stood a
// moment: then it is `sure` to be more, which is when the button swells and something slow
// may be got ready, and once it has stood long enough it is `held`. Lifted, taken away or
// slid off before that, it is `let_go`, and a lift is the tap it always was.
//
// A finished hold ends in a click, as every press does, and that click is no tap: the button
// asks `tapped` before it acts on one. Keys and assistive technology click without a press,
// so a button's second thing must also be somewhere it can be chosen, such as a menu.

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { assert } from '../shared/assert'

export const hold_sure_ms = 160
export const hold_ms = 340
const stray_px = 14

export type Hold = {
  able: () => boolean
  sure: () => void
  held: () => void
  let_go: () => void
}

type Pressed = { readonly pointer: number; readonly x: number; readonly y: number }

type HoldState =
  | { phase: 'idle' | 'consumed' }
  | { phase: 'press' | 'preview'; from: Pressed; timers: ReturnType<typeof setTimeout>[] }

export class PressHold {
  private state: HoldState = { phase: 'idle' }

  // `hold` is asked for each time, so a button may give its newest.
  constructor(private readonly hold: () => Hold) {}

  down({ pointerId, clientX, clientY, button }: PointerDown): void {
    if ('from' in this.state) return
    this.state = { phase: 'idle' }
    if (button !== 0 || !this.hold().able()) return

    const from = { pointer: pointerId, x: clientX, y: clientY }
    const preview = () => {
      if (this.state.phase !== 'press' || this.state.from !== from) return
      this.state.phase = 'preview'
      this.hold().sure()
    }
    const finish = () => {
      if (this.state.phase !== 'preview' || this.state.from !== from) return
      this.clear('consumed')
      this.hold().held()
    }
    const timers = [setTimeout(preview, hold_sure_ms), setTimeout(finish, hold_ms)]
    this.state = { phase: 'press', from, timers }
  }

  move({ pointerId, clientX, clientY }: PointerAt): void {
    if (!('from' in this.state) || this.state.from.pointer !== pointerId) return
    const { from } = this.state
    if (Math.hypot(clientX - from.x, clientY - from.y) > stray_px) this.end()
  }

  end = (event?: Pick<PointerEvent, 'pointerId'>): void => {
    if (!('from' in this.state)) return
    if (event && event.pointerId !== this.state.from.pointer) return

    const preview = this.state.phase === 'preview'
    this.clear('idle')
    if (preview) this.hold().let_go()
  }

  // A keyboard click always reaches the action.
  tapped(event: { detail: number }): boolean {
    const consumed = this.state.phase === 'consumed'
    if (consumed) this.state = { phase: 'idle' }
    return event.detail === 0 || !consumed
  }

  private clear(phase: 'idle' | 'consumed'): void {
    assert('timers' in this.state, 'only a live press can finish')
    for (const timer of this.state.timers) clearTimeout(timer)
    this.state = { phase }
  }
}

type PointerAt = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>
type PointerDown = PointerAt & Pick<PointerEvent, 'button'>

// The handlers of a button that can be held, and the question its click asks.
export function use_press_hold(hold: Hold) {
  const latest = useRef(hold)
  latest.current = hold
  const press = useMemo(() => new PressHold(() => latest.current), [])
  useEffect(() => press.end, [press])

  // A framed page loses the focus to the page around it while a press goes on, and its pointer
  // events still come, so only an unfocused whole window ends the press.
  useEffect(() => {
    const away = new AbortController()
    const reset = () => press.end()
    const options = { signal: away.signal }
    if (window.parent === window) window.addEventListener('blur', reset, options)
    window.addEventListener('pagehide', reset, options)
    document.addEventListener('visibilitychange', reset, options)
    return () => away.abort()
  }, [press])
  useEffect(() => {
    if (!hold.able()) press.end()
  })
  const events = {
    onPointerDown: (event: PointerEvent) => press.down(event),
    onPointerMove: (event: PointerEvent) => press.move(event),
    onPointerUp: press.end,
    onPointerCancel: press.end,

    // A finger held on a page asks some browsers for a menu, which would take the press away.
    onContextMenu: (event: MouseEvent) => event.preventDefault(),
  }
  return { events, tapped: (event: MouseEvent) => press.tapped(event) }
}

// A button's second thing, beside its tap: held, right-clicked, or asked for from the keyboard
// with Shift+F10 or the menu key. `said` tells a screen reader how. While a press is sure to be
// a hold, the button is `data-holding`, and swells. Without `second` it is a button like any
// other.
export function use_second(said: string, second: (() => void) | undefined) {
  const [holding, holding_set] = useState(false)
  const hold = use_press_hold({
    able: () => second !== undefined,
    sure: () => holding_set(true),
    held: () => {
      holding_set(false)
      second?.()
    },
    let_go: () => holding_set(false),
  })

  if (second === undefined) return { props: {}, tapped: () => true }

  const props = {
    ...hold.events,
    'data-holding': holding,
    'aria-description': said,
    'aria-keyshortcuts': 'Shift+F10',
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault()
      second()
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return

      event.preventDefault()
      second()
    },
  }
  return { props, tapped: hold.tapped }
}
