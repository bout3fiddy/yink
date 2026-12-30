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
  same?: () => unknown
  sure: () => void
  held: () => void
  let_go: () => void
}

type Pressed = { readonly pointer: number; readonly x: number; readonly y: number }

type HoldState =
  | { phase: 'idle' | 'consumed' }
  | {
      phase: 'press' | 'preview'
      from: Pressed
      timers: ReturnType<typeof setTimeout>[]
      key: unknown
    }

export class PressHold {
  private state: HoldState = { phase: 'idle' }

  constructor(private readonly hold: () => Hold) {}

  down({ pointerId, clientX, clientY, button, isPrimary }: PointerDown): void {
    if ('from' in this.state) return
    this.state = { phase: 'idle' }
    const hold = this.hold()
    if (button !== 0 || isPrimary === false || !hold.able()) return

    const from = { pointer: pointerId, x: clientX, y: clientY }
    const key = hold.same?.()
    const preview = () => {
      if (this.state.phase !== 'press' || this.state.from !== from) return
      if (!this.still(key)) return this.end()
      this.state.phase = 'preview'
      this.hold().sure()
    }
    const finish = () => {
      if (this.state.phase !== 'preview' || this.state.from !== from) return
      if (!this.still(key)) return this.end()
      this.clear('consumed')
      this.hold().held()
    }
    const timers = [setTimeout(preview, hold_sure_ms), setTimeout(finish, hold_ms)]
    this.state = { phase: 'press', from, timers, key }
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

  tapped(event: { detail: number }): boolean {
    const consumed = this.state.phase === 'consumed'
    if (consumed) this.state = { phase: 'idle' }
    return event.detail === 0 || !consumed
  }

  same(same?: () => unknown): boolean {
    if (!('from' in this.state)) return true
    return this.state.key === same?.()
  }

  private still(key: unknown): boolean {
    const hold = this.hold()
    return hold.able() && hold.same?.() === key
  }

  private clear(phase: 'idle' | 'consumed'): void {
    assert('timers' in this.state, 'only a live press can finish')
    for (const timer of this.state.timers) clearTimeout(timer)
    this.state = { phase }
  }
}

type PointerAt = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>
type PointerDown = PointerAt & Pick<PointerEvent, 'button'> & { readonly isPrimary?: boolean }

export function use_press_hold(hold: Hold) {
  const latest = useRef(hold)
  latest.current = hold
  const press = useMemo(() => new PressHold(() => latest.current), [])
  useEffect(() => press.end, [press])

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
    if (!hold.able() || !press.same(hold.same)) press.end()
  })
  const events = {
    onPointerDown: (event: PointerEvent) => press.down(event),
    onPointerMove: (event: PointerEvent) => press.move(event),
    onPointerUp: press.end,
    onPointerCancel: press.end,

    onContextMenu: (event: MouseEvent) => event.preventDefault(),
  }
  return { events, tapped: (event: MouseEvent) => press.tapped(event) }
}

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
