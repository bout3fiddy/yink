// The side panel's left edge (home_work.css): dragged or stepped with the keys, it sets the
// panel's width in --ask-width on the shell and remembers the preference on this device. Only
// mounted while the sheet stands at the side (ask_side_query).
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'

export const ask_width_default_px = 460
export const ask_width_min_px = 320
export const ask_width_max_px = 720
const page_min_px = 280
const key_step_px = 24
const storage_key = 'tldraw-sync.ask-width'

export function ask_width_clamp(width: number, max: number): number {
  return Math.max(ask_width_min_px, Math.min(max, Math.round(width)))
}

function read_width(): number {
  try {
    const raw = window.localStorage.getItem(storage_key)
    const width = Number(raw)

    if (
      Number.isSafeInteger(width) &&
      width >= ask_width_min_px &&
      width <= ask_width_max_px
    ) {
      return width
    }
  } catch {
    // Private browsing may refuse storage.
  }

  return ask_width_default_px
}

function save_width(value: number): void {
  try {
    window.localStorage.setItem(storage_key, String(value))
  } catch {
    // Private browsing may refuse storage; the choice still holds for this visit.
  }
}

const closest_of = (el: HTMLElement | null, selector: string): HTMLElement | null =>
  typeof el?.closest === 'function' ? el.closest<HTMLElement>(selector) : null

function use_ask_room(handle: RefObject<HTMLDivElement>, width: number): number {
  const [room, room_set] = useState(0)

  useLayoutEffect(() => {
    const edge = handle.current
    const host = closest_of(edge, '.page-turn') ?? closest_of(edge, '.board')

    if (!host || typeof ResizeObserver === 'undefined') return

    const measure = () => room_set(host.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(host)
    return () => observer.disconnect()
  }, [handle])

  useLayoutEffect(() => {
    closest_of(handle.current, '.shell')?.style.setProperty('--ask-width', `${width}px`)
  }, [handle, width])

  useLayoutEffect(() => {
    const shell = closest_of(handle.current, '.shell')
    return () => {
      shell?.style.removeProperty('--ask-width')
      if (shell) delete shell.dataset.askResizing
    }
  }, [handle])

  return room
}

type Drag = { id: number; x: number; width: number }

function use_ask_edge(
  handle: RefObject<HTMLDivElement>,
  width: number,
  maximum: number,
  preview: (value: number | null) => void,
  commit: (value: number) => void,
) {
  const drag = useRef<Drag | null>(null)
  const set_resizing = (active: boolean) => {
    const shell = closest_of(handle.current, '.shell')
    if (!shell) return
    if (active) shell.dataset.askResizing = 'true'
    else delete shell.dataset.askResizing
  }
  const finish = (event: PointerEvent<HTMLDivElement>, save: boolean) => {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    event.stopPropagation()
    drag.current = null
    set_resizing(false)
    if (!save) return preview(null)
    const next = ask_width_clamp(start.width + start.x - event.clientX, maximum)
    if (next === start.width) return preview(null)
    commit(next)
  }

  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || event.button !== 0 || drag.current) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, x: event.clientX, width }
      set_resizing(true)
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current
      if (start?.id !== event.pointerId) return
      event.stopPropagation()
      if (!event.currentTarget.offsetWidth) return finish(event, false)
      preview(ask_width_clamp(start.width + start.x - event.clientX, maximum))
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => finish(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => finish(event, false),
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      const next = {
        Home: ask_width_min_px,
        End: maximum,
        ArrowLeft: width + key_step_px,
        ArrowRight: width - key_step_px,
      }[event.key]
      if (next === undefined || drag.current) return
      event.preventDefault()
      event.stopPropagation()
      commit(ask_width_clamp(next, maximum))
    },
  }
}

export function AskSize() {
  const [preferred, prefer] = useState(read_width)
  const [preview, preview_set] = useState<number | null>(null)
  const handle = useRef<HTMLDivElement>(null)
  const [room, room_set] = useState(0)
  const maximum =
    room > 0 ? ask_width_clamp(room - page_min_px, ask_width_max_px) : ask_width_max_px
  const width = ask_width_clamp(preview ?? preferred, maximum)
  const measured = use_ask_room(handle, width)

  if (measured !== room) room_set(measured)

  const commit = (value: number) => {
    prefer(value)
    save_width(value)
    preview_set(null)
  }
  const events = use_ask_edge(handle, width, maximum, preview_set, commit)

  return (
    <div
      ref={handle}
      className="chat-edge"
      role="separator"
      tabIndex={0}
      aria-label="Panel width"
      aria-orientation="vertical"
      aria-valuemin={ask_width_min_px}
      aria-valuemax={maximum}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      {...events}
    />
  )
}
