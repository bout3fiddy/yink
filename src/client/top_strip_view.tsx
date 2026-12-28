// The pen's top left, drawn: folded, one stone of Menu and Home; open, a strip of the list of
// boards, Home, and the board's name after its project's, which opens the project's page. The
// board's name opens the board's home (board_home.tsx). The
// views and pages of the drawing stand after it in the title slot, and fold with it. See
// top_strip.ts.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react'
import type { BoardProject } from '../shared/board_project'
import { button_taps } from './contacts'
import { icon_boards, icon_home, icon_search } from './icons'
import { Button } from './button'
import { jump_open } from './jump_open'
import { place_path, type Place } from './home_place'
import { motion_ease, motion_ms } from './motion'
import { strip_folds, strip_open, type StripPress } from './top_strip'
import { board_home_set, use_board_home } from './board_home_open'

// Whether the strip is open on the board on screen, and its moves. While the list of boards is
// shown the strip is not on screen, and nothing folds it: it is as it was when the list closes.
// Going anywhere folds it at once, with the board it was open on; a press on the canvas or
// Escape folds it back the way it came.
export function use_strip(
  active: string | null,
  listed: boolean,
  toggle: RefObject<HTMLButtonElement>,
) {
  const [open_on, open_on_set] = useState<string | null>(null)
  const phase = !strip_open(open_on, active) ? 'folded' : listed ? 'covered' : 'open'
  const fold = useCallback(() => open_on_set(null), [])
  const unfold = useCallback(() => {
    open_on_set(active)
    window.requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }))
  }, [active, toggle])
  const fold_back = use_fold_back(phase === 'folded', toggle, fold)

  useEffect(() => {
    if (phase !== 'open') return

    // The views of a drawing or its pages, opened from the strip, are open.
    const opened = () => document.querySelector('.headline [aria-expanded="true"]') !== null
    const pressed = (event: PointerEvent) => {
      if (strip_folds(press_place(event.target), opened())) fold_back(false)
    }
    const keyed = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || escape_elsewhere(event)) return

      if (!strip_folds('escape', opened())) return

      fold_back(document.activeElement?.closest('.headline') !== null)
    }
    document.addEventListener('pointerdown', pressed, true)
    window.addEventListener('keydown', keyed)
    return () => {
      document.removeEventListener('pointerdown', pressed, true)
      window.removeEventListener('keydown', keyed)
    }
  }, [phase, fold_back])

  return { open: phase !== 'folded', fold, unfold }
}

function escape_elsewhere(event: KeyboardEvent): boolean {
  if (document.querySelector('dialog[open], [role="dialog"], [role="menu"]') !== null) return true

  return event.composedPath().some(
    (node) => node instanceof Element && node.matches('aside, dialog, .bottom-sheet, .chat__sheet'),
  )
}

// The row going back under its first stone the way it came out, at the board's time for a
// change of place and gathering speed as it goes, taking no touch while it goes. Once it is
// under the stone, it folds, and the stone is Menu again: focused, when the focus was in the row.
// Whatever interrupts the animation, the row never stays inert.
const fold_back_ms_max = 1200
const fold_back_grace_ms = 250

function use_fold_back(folded: boolean, toggle: RefObject<HTMLButtonElement>, fold: () => void) {
  const going = useRef<{
    row: HTMLElement
    motion: Animation
    timer: number
    refocus: boolean
  } | null>(null)

  const clear = useCallback(() => {
    const was = going.current

    if (was === null) return

    going.current = null
    window.clearTimeout(was.timer)
    was.motion.cancel()
    was.row.inert = false

    if (was.refocus) toggle.current?.focus()
  }, [toggle])

  // Folded, the row is let go of its motion before it is seen: the stone stands as it is.
  useLayoutEffect(() => {
    if (folded) clear()
  }, [folded, clear])

  useEffect(() => clear, [clear])

  return useCallback(
    (refocus: boolean) => {
      if (going.current !== null) return

      const stone = toggle.current
      const row = stone?.closest('.title--strip')?.parentElement ?? null
      const ms = motion_ms('standard')

      if (ms === 0 || stone === null || row === null) {
        fold()

        if (refocus) window.requestAnimationFrame(() => toggle.current?.focus())

        return
      }

      const { out, under } = strip_reach(row, stone)
      const timing = { duration: ms, easing: motion_ease(true), fill: 'forwards' as const }
      const motion = row.animate([{ clipPath: out }, { clipPath: under }], timing)
      row.inert = true
      const done = () => {
        if (going.current?.motion !== motion) return

        fold()
      }
      const timer = window.setTimeout(done, Math.min(fold_back_ms_max, ms + fold_back_grace_ms))
      going.current = { row, motion, timer, refocus }
      motion.addEventListener('finish', done)
      motion.addEventListener('cancel', done)
    },
    [toggle, fold],
  )
}

function press_place(target: EventTarget | null): StripPress {
  if (!(target instanceof Element)) return 'elsewhere'

  if (target.closest('.headline') !== null) return 'strip'

  return target.closest('.tl-canvas') !== null ? 'canvas' : 'elsewhere'
}

type StripProps = {
  // The board on screen, whose name opens its home.
  board: string | null
  toggle: RefObject<HTMLButtonElement>
  open: boolean
  title: string | null
  project: BoardProject | null

  // The list of boards the Boards button opens.
  rail: string
  onUnfold: () => void
  onBoards: () => void
  onPlace: (to: Place) => void
}

function StripJump() {
  return (
    <Button
      kind="icon"
      className="title__jump"
      aria-label="Jump"
      title="Jump (⌘K)"
      onClick={jump_open}
    >
      {icon_search}
    </Button>
  )
}

export function TopStrip({ board, toggle, open, title, project, rail, ...moves }: StripProps) {
  const root = useRef<HTMLDivElement>(null)
  use_unfurl(root, open)
  useLayoutEffect(() => button_taps(root.current!), [])

  // Home, one press from any board, folded or open: going Home was Menu, then Home, most often.
  const home = (
    <a
      className="rail-toggle title__home"
      href={place_path('home', window_search())}
      draggable={false}
      aria-label="Home"
      title="Home"
      onClick={(event) => place_go(event, 'home', moves.onPlace)}
    >
      {icon_home}
    </a>
  )
  return (
    <div ref={root} className="title title--strip" data-folded={!open}>
      {open ? (
        <button
          ref={toggle}
          type="button"
          className="rail-toggle"
          aria-expanded={false}
          aria-controls={rail}
          aria-label="Boards"
          title="Boards"
          onClick={moves.onBoards}
        >
          {icon_boards}
        </button>
      ) : (
        <button
          ref={toggle}
          type="button"
          className="rail-toggle title__menu"
          aria-expanded={false}
          aria-label="Menu"
          title="Menu"
          onClick={moves.onUnfold}
        >
          {icon_boards}
        </button>
      )}
      {home}
      <StripJump />
      {title !== null && (
        <StripName
          board={board}
          name={title}
          project={project}
          open={open}
          onPlace={moves.onPlace}
        />
      )}
    </div>
  )
}

type NameProps = {
  board: string | null
  name: string
  project: BoardProject | null
  open: boolean
  onPlace: (to: Place) => void
}

// The board's name, after its project's, which is a way to the project's page. Folded, it is
// still the page's heading, for a screen reader alone. Open, the board's name opens the board's
// home, and pressed again, puts it away.
function StripName({ board, name, project, open, onPlace }: NameProps) {
  const to: Place | null = project === null ? null : `project-${project.id}`
  const home = use_board_home(board)
  return (
    <h1 className="title__name">
      {project !== null && to !== null && open && (
        <a
          className="title__project"
          href={place_path(to, window_search())}
          draggable={false}
          onClick={(event) => place_go(event, to, onPlace)}
        >
          {project.name}
        </a>
      )}
      {project !== null && !open && <span className="title__project">{project.name}</span>}
      {open && board !== null ? (
        <button
          type="button"
          className="title__board"
          aria-expanded={home}
          onClick={() => board_home_set(home ? null : board)}
        >
          {name}
        </button>
      ) : (
        <span className="title__board">{name}</span>
      )}
    </h1>
  )
}

function window_search(): string {
  return typeof window === 'undefined' ? '' : window.location.search
}

// A place is a real link, so it opens in a tab of its own with the usual modifier click.
function place_go(event: MouseEvent, to: Place, onPlace: (to: Place) => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

  if (event.altKey) return

  event.preventDefault()
  onPlace(to)
}

// Opened, the row comes out sideways from under the stone it was folded into, quickly: its
// moving edge is round, as the stone's is. It goes back the same way (use_fold_back).
function use_unfurl(root: RefObject<HTMLDivElement>, open: boolean) {
  const was = useRef(open)
  useLayoutEffect(() => {
    const opened = open && !was.current
    was.current = open
    const row = root.current?.parentElement

    if (!opened || row === null || row === undefined) return

    const ms = motion_ms('standard')

    if (ms === 0) return

    const { out, under } = strip_reach(row, root.current!.firstElementChild!)
    row.animate([{ clipPath: under }, { clipPath: out }], { duration: ms, easing: motion_ease() })
  }, [open, root])
}

// The row's moving edge, out after its last stone and under its first: past the stones'
// shadows, so they are whole while it moves.
function strip_reach(row: HTMLElement, first: Element) {
  const reach_px = 12
  const box = row.getBoundingClientRect()
  const ends = [...row.children].map((child) => child.getBoundingClientRect().right)
  const clip = (right_px: number) =>
    `inset(-${reach_px}px ${Math.max(0, right_px)}px -${reach_px}px -${reach_px}px round 30px)`
  return {
    out: clip(box.right - Math.max(...ends) - reach_px),
    under: clip(box.right - first.getBoundingClientRect().right - reach_px),
  }
}
