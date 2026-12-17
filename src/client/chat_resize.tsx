// Only this local preference changes during a resize. The editor and chat stay mounted. Pulled
// on past the narrowest, the edge takes the whole chat along with the finger (pull.ts), and
// a pull far or fast enough puts the chat away; a resize alone never does.
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { assert } from '../shared/assert'
import type { Role } from '../shared/constants'
import { pull_away, pull_move, pull_show, pull_start, type Pull } from './pull'
import { thread_hold, type ThreadHold } from './thread_resize'

const width_default_px = 440
const width_min_px = 320
const width_max_px = 720
const canvas_min_px = 360
const key_step_px = 24

function clamp(width: number, max: number): number {
  return Math.max(width_min_px, Math.min(max, Math.round(width)))
}

function read_width(key: string): number {
  try {
    const raw = localStorage.getItem(key)
    const width = Number(raw)

    if (Number.isSafeInteger(width) && width >= width_min_px && width <= width_max_px) return width
  } catch {
    // Private browsing may refuse storage.
  }

  return width_default_px
}

type Preference = { preferred: number; save: (width: number) => void }

export function use_chat_width(role: Role): Preference {
  const key = `tldraw-sync.chat-width.${role}`
  const [preferred, prefer] = useState(() => read_width(key))
  const save = (value: number) => {
    prefer(value)

    try {
      localStorage.setItem(key, String(value))
    } catch {
      // The drawer owner keeps the preference across closes during this visit.
    }
  }

  return { preferred, save }
}

// Measure the board, not the window: the docked list has already taken its share. A temporary
// clamp (including rotation) never replaces the person's preferred width in storage.
type SizeProps = Preference & { controls: string; close: () => void }

export function ChatSize({ preferred, save, controls, close }: SizeProps) {
  const [preview, preview_set] = useState<number | null>(null)
  const [room, room_set] = useState(0)
  const handle = useRef<HTMLDivElement>(null)
  const maximum = clamp(room - canvas_min_px, width_max_px)
  const width = clamp(preview ?? preferred, maximum)

  useLayoutEffect(() => {
    const board = handle.current?.closest<HTMLElement>('.board')
    assert(board != null, 'the chat edge belongs to a board')
    const measure = () => room_set(board.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(board)

    return () => {
      observer.disconnect()
    }
  }, [])

  const drag = use_thread_hold(handle, width)
  const commit = (value: number) => {
    save(value)
    preview_set(null)
  }
  const events = use_edge_events(width, maximum, preview_set, commit, close, drag)

  return (
    <div
      ref={handle}
      className="chat-edge"
      role="separator"
      tabIndex={0}
      aria-label="Chat width"
      aria-orientation="vertical"
      aria-controls={controls}
      aria-valuemin={width_min_px}
      aria-valuemax={maximum}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      {...events}
    />
  )
}

// The thread holds the reader's place through every change of width: through a drag, the
// hold taken as it began, and otherwise one for the change alone.
function use_thread_hold(handle: RefObject<HTMLDivElement>, width: number) {
  const hold = useRef<ThreadHold | null>(null)
  const ending = useRef(false)
  const [, ended] = useState(0)
  useLayoutEffect(() => {
    const shell = handle.current?.closest<HTMLElement>('.shell')
    assert(shell != null, 'the drawer shares its width with the canvas and the headline')
    const once = hold.current ?? thread_hold(drawer_of(handle.current!), false)
    once?.before()
    shell.style.setProperty('--drawer-width', `${width}px`)
    once?.after(width)
  }, [width])
  useLayoutEffect(() => {
    const shell = handle.current?.closest<HTMLElement>('.shell')
    const board = handle.current?.closest<HTMLElement>('.board')
    return () => {
      shell?.style.removeProperty('--drawer-width')
      if (board) delete board.dataset.resizing
    }
  }, [])
  // After the width the drag ends at is set: the canvas takes its room again, once, and every
  // message is laid out at that width.
  useLayoutEffect(() => {
    if (!ending.current) return

    ending.current = false
    const board = handle.current?.closest<HTMLElement>('.board')
    if (board) delete board.dataset.resizing
    hold.current?.end()
    hold.current = null
  })

  return {
    begin() {
      const edge = handle.current!
      const board = edge.closest<HTMLElement>('.board')
      // The canvas lies whole under the chat while its edge moves, and is drawn once.
      if (board) board.dataset.resizing = 'true'
      hold.current = thread_hold(drawer_of(edge), true)
    },
    finish() {
      ending.current = true
      ended((count) => count + 1)
    },
  }
}

type Drag = { id: number; x: number; width: number; pull: Pull }
type Shown = { preview: (width: number | null) => void; commit: (width: number) => void }

const drawer_of = (edge: HTMLElement) => {
  const found = edge.closest<HTMLElement>('.drawer')
  assert(found !== null, 'the chat edge belongs to the drawer')
  return found
}

// One move of a drag on the edge, or its lift (`end`): the width under the finger, and past
// the narrowest, the chat taken along; let go, the width kept, or the chat put away.
function edge_move(
  event: PointerEvent<HTMLDivElement>,
  start: Drag,
  phase: 'preview' | 'commit',
  max: number,
  shown: Shown,
  close: () => void,
) {
  const drawer = drawer_of(event.currentTarget)
  const wanted = start.width + start.x - event.clientX
  const next = clamp(wanted, max)
  // How far past the narrowest the finger has taken the chat.
  const away = width_min_px - wanted

  if (phase === 'preview') {
    // The speed is the moves', not the lift's, which comes where the last move left the finger.
    start.pull = pull_move(start.pull, event.clientX, event.timeStamp)
    shown.preview(next)
    return pull_show(drawer, away > 0 ? away : 0)
  }

  if (pull_away(away, start.pull.speed)) {
    shown.preview(null)
    return close()
  }

  pull_show(drawer, null)

  if (next === start.width) return shown.preview(null)

  shown.commit(next)
}

function use_edge_events(
  width: number,
  max: number,
  preview: (width: number | null) => void,
  commit: (width: number) => void,
  close: () => void,
  lifted: { begin: () => void; finish: () => void },
) {
  const drag = useRef<Drag | null>(null)
  const cancel = (edge: HTMLElement) => {
    drag.current = null
    preview(null)
    pull_show(drawer_of(edge), null)
    lifted.finish()
  }
  const track = (event: PointerEvent<HTMLDivElement>, phase: 'preview' | 'commit') => {
    const start = drag.current

    if (start?.id !== event.pointerId) return

    event.stopPropagation()

    // A rotation or software keyboard may hide the edge mid-gesture.
    if (!event.currentTarget.offsetWidth) return cancel(event.currentTarget)

    if (phase === 'commit') drag.current = null

    edge_move(event, start, phase, max, { preview, commit }, close)

    if (phase === 'commit') lifted.finish()
  }

  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || event.button !== 0 || drag.current) return

      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = {
        id: event.pointerId,
        x: event.clientX,
        width,
        pull: pull_start(event.clientX, event.timeStamp),
      }
      lifted.begin()
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => track(event, 'preview'),
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => track(event, 'commit'),
    onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => {
      if (drag.current?.id === event.pointerId) cancel(event.currentTarget)
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      const next = {
        Home: width_min_px,
        End: max,
        ArrowLeft: width + key_step_px,
        ArrowRight: width - key_step_px,
      }[event.key]

      if (next === undefined || drag.current) return

      event.preventDefault()
      event.stopPropagation()
      commit(clamp(next, max))
    },
  }
}
