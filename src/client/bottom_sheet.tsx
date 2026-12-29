import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { assert } from '../shared/assert'
import { AskSize } from './ask_resize'
import { Presence, rise_in } from './motion'
import { pull_away, pull_move, pull_show, pull_start, type Pull } from './pull'
import './bottom_sheet.css'

const press_slop_px = 10

const rest_ms = 50

type Props = {
  open: boolean

  title: string
  line: ReactNode
  lead?: ReactNode
  close: () => void
  children: ReactNode

  foot?: ReactNode

  pull?: boolean

  away?: () => void

  name: string

  turned?: boolean
}

export type SheetPlace = Pick<Props, 'open' | 'close' | 'pull' | 'away' | 'turned'>

export function BottomSheet(props: Props) {
  const { open, title, line, lead, close, children, foot, pull = true, away = close } = props
  const turned = props.turned === true
  use_escape(open, close)
  const sheet = use_turned_in(turned)
  const pulling = use_pull_down(close, pull, sheet)
  const [scrolled, scrolled_set] = useState(false)

  return (
    <Presence show={open}>
      <div
        className="bottom-sheet__tint"
        aria-hidden="true"
        data-turned={turned || undefined}
        onClick={away}
      />
      <div
        ref={sheet}
        className="bottom-sheet"
        role="group"
        aria-label={title}
        data-sheet={props.name}
        data-scrolled={scrolled || undefined}
        data-turned={turned || undefined}
      >
        <div className="bottom-sheet__head" {...(pull ? pulling : {})}>
          <span className="bottom-sheet__grabber" aria-hidden="true" />
          {lead}
          <p className="bottom-sheet__title">{title}</p>
          {line !== null && <p className="bottom-sheet__line">{line}</p>}
        </div>
        <div
          className="bottom-sheet__body"
          onScroll={(event) => scrolled_set(event.currentTarget.scrollTop > 0)}
        >
          {children}
        </div>
        {foot !== undefined && <div className="bottom-sheet__foot">{foot}</div>}
        {!pull && <AskSize />}
      </div>
    </Presence>
  )
}

function use_turned_in(turned: boolean) {
  const sheet = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!turned || sheet.current === null) return

    for (const part of sheet.current.children) {
      if (part instanceof HTMLElement) rise_in(part)
    }
  }, [])
  return sheet
}

function use_escape(open: boolean, close: () => void) {
  const closing = useRef(close)
  closing.current = close
  useEffect(() => {
    if (!open) return

    const key_down = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return

      if (document.querySelector('dialog[open], [role="dialog"], [role="menu"]') !== null) return

      event.preventDefault()
      event.stopPropagation()
      closing.current()
    }
    window.addEventListener('keydown', key_down, true)
    return () => window.removeEventListener('keydown', key_down, true)
  }, [open])
}

type Press = { id: number; y: number; at_ms: number; pull: Pull | null }

const sheet_of = (head: HTMLElement) => {
  const sheet = head.parentElement
  assert(sheet?.classList.contains('bottom-sheet') === true, 'a sheet is pulled by its head')
  return sheet
}

function hold(head: HTMLElement, id: number) {
  try {
    head.setPointerCapture(id)
  } catch {
  }
}

const down_px = (event: PointerEvent, press: Press) => event.clientY - press.y - press_slop_px

function reset_pull(
  press: { current: Press | null },
  sheet: { current: HTMLElement | null },
) {
  const at = press.current
  press.current = null
  if (at === null || at.pull === null || sheet.current === null) return

  pull_show(sheet.current, null)
}

function use_pull_release(
  press: { current: Press | null },
  enabled: boolean,
  sheet: { current: HTMLElement | null },
) {
  useLayoutEffect(() => {
    if (!enabled) reset_pull(press, sheet)
  }, [enabled, press, sheet])

  useEffect(() => {
    const reset = () => reset_pull(press, sheet)
    if (window.parent === window) window.addEventListener('blur', reset)
    window.addEventListener('pagehide', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      window.removeEventListener('blur', reset)
      window.removeEventListener('pagehide', reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [press, sheet])
}

function use_pull_down(
  close: () => void,
  enabled: boolean,
  sheet: RefObject<HTMLElement | null>,
) {
  const press = useRef<Press | null>(null)

  use_pull_release(press, enabled, sheet)

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (press.current !== null || !event.isPrimary || event.button !== 0) return

      press.current = {
        id: event.pointerId,
        y: event.clientY,
        at_ms: event.timeStamp,
        pull: null,
      }
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const at = press.current

      if (at?.id !== event.pointerId) return

      if (at.pull === null) {
        if (event.clientY - at.y < press_slop_px) return

        at.pull = pull_start(at.y, at.at_ms)
        hold(event.currentTarget, event.pointerId)
      }

      at.pull = pull_move(at.pull, event.clientY, event.timeStamp)
      pull_show(sheet_of(event.currentTarget), down_px(event, at))
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const at = press.current

      if (at?.id !== event.pointerId) return

      press.current = null

      if (at.pull === null) return

      const still = event.timeStamp - at.pull.at_ms > rest_ms

      if (pull_away(down_px(event, at), still ? 0 : at.pull.speed)) return close()

      pull_show(sheet_of(event.currentTarget), null)
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => {
      if (press.current?.id !== event.pointerId) return

      press.current = null
      pull_show(sheet_of(event.currentTarget), null)
    },
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => {
      if (press.current?.id !== event.pointerId) return

      press.current = null
      pull_show(sheet_of(event.currentTarget), null)
    },
  }
}
