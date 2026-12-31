import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { assert } from '../shared/assert'
import type { Filing } from '../shared/board_project'
import { contacts_listen, type EndReason } from './contacts'
import { laid_top, reflow } from './motion'
import {
  filing_with,
  place_fit,
  place_found,
  place_last,
  place_of,
  place_over,
  places_same,
  type Held,
  type Over,
  type Place,
} from './rail_place'

export const drag_hold_ms = 350

const drag_slop_px = 8

const drag_spring_ms = 600

const drag_edge_px = 44
const drag_scroll_px_max = 12

export type Drag = {
  readonly held: Held
  readonly filing: Filing
  readonly target: string | null
  readonly rising: boolean
}

export type DragWiring = {
  filing: Filing
  stand: string | null
  folded(project: string): boolean
  unfold(project: string): void

  rise(): void

  place(held: Held, from: Place, to: Place, next: Filing): void

  menu(held: Held | null): void

  reconcile?(shown: Filing, held: Held): Filing

  flat?: boolean
}

type Wired = { readonly current: DragWiring }

type Show = (drag: Drag | null, also?: () => void) => void

export function use_rail_drag(nav: HTMLElement | null, wiring: DragWiring): Drag | null {
  const [drag, drag_set] = useState<Drag | null>(null)
  const wired = useRef(wiring)
  wired.current = wiring
  useEffect(() => {
    if (nav === null) return

    const show: Show = (next, also) => {
      const change = () => {
        also?.()
        drag_set(next)
      }
      relist(nav, change)
    }
    return drag_listen(nav, wired, show)
  }, [nav])
  return drag
}

function drag_listen(nav: HTMLElement, wired: Wired, show: Show) {
  const slide = new Slide(nav, wired, show)
  const heard: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', (event: PointerEvent) => slide.down(event)],
    ['pointermove', (event: PointerEvent) => slide.move(event)],
    ['pointerup', (event: PointerEvent) => slide.up(event)],
    ['pointercancel', (event: PointerEvent) => slide.cancel(event.pointerId)],
    ['mousedown', (event: Event) => slide.still(event), { capture: true }],
    ['click', (event: Event) => slide.still(event), { capture: true }],
    ['touchmove', (event: Event) => slide.still(event), { passive: false }],
    ['contextmenu', (event: Event) => slide.context(event)],
    ['dragstart', (event: Event) => slide.still(event)],
    ['keydown', (event: KeyboardEvent) => row_keys(event, nav, wired.current)],
  ]

  for (const [type, listener, options] of heard) {
    nav.addEventListener(type, listener as EventListener, options)
  }

  const uncontact = contacts_listen({
    ended: ({ contact, reason }) => slide.contact_ended(contact.id, reason),
  })

  return () => {
    uncontact()
    slide.end(false, true)

    for (const [type, listener, options] of heard) {
      nav.removeEventListener(type, listener as EventListener, options)
    }
  }
}

type Press = {
  held: Held
  pointer: number
  x: number
  y: number
  timer: number
  phase: 'waiting' | 'held' | 'dragging'
}

class Slide {
  private press: Press | null = null

  private lifted: Filing | null = null
  private from: Place = { to: null, index: 0 }
  private at: Place = { to: null, index: 0 }
  private shown: Drag | null = null
  private y = 0
  private frame = 0

  private spring: { key: string; timer: number } | null = null

  private dropped = false

  constructor(
    private readonly nav: HTMLElement,
    private readonly wired: Wired,
    private readonly show: Show,
  ) {}

  down(event: PointerEvent): void {
    const held = held_at(event.target as Element)

    if (this.press !== null || held === null || event.button !== 0 || !event.isPrimary) return

    const pointer = event.pointerId
    const timer = window.setTimeout(() => this.take(pointer), drag_hold_ms)
    const { clientX: x, clientY: y } = event
    this.press = { held, pointer, x, y, timer, phase: 'waiting' }
  }

  private take(pointer: number): void {
    const press = this.press

    if (press === null || press.pointer !== pointer) return

    const { filing, reconcile } = this.wired.current
    const lifted = reconcile === undefined ? filing : reconcile(filing, press.held)
    const from = place_found(lifted, press.held)

    if (from === null) {
      this.end(false)
      return
    }

    try {
      this.nav.setPointerCapture(pointer)
    } catch {
      this.end(false)
      return
    }

    press.phase = 'held'
    this.lifted = lifted
    this.from = from
    this.at = from
    this.y = press.y
    this.shown = { held: press.held, filing: lifted, target: null, rising: false }
    this.show(this.shown, () => this.wired.current.menu(null))
    this.frame = window.requestAnimationFrame(() => this.step())
  }

  move(event: PointerEvent): void {
    const press = this.press

    if (press === null || event.pointerId !== press.pointer) return

    const strayed = Math.hypot(event.clientX - press.x, event.clientY - press.y) > drag_slop_px

    if (press.phase !== 'waiting') {
      this.y = event.clientY
      if (strayed) press.phase = 'dragging'
      return
    }

    if (strayed) this.end(false)
  }

  private step(): void {
    const press = this.press

    if (!press || press.phase === 'waiting') return

    const { stand } = this.wired.current
    const rising = stand !== null && this.y < this.nav.getBoundingClientRect().top

    if (!rising && press.phase === 'dragging') this.scroll()

    this.latch(rising)
    this.frame = window.requestAnimationFrame(() => this.step())
  }

  private scroll(): void {
    const box = this.nav.getBoundingClientRect()
    const above = box.top + drag_edge_px - this.y
    const below = this.y - (box.bottom - drag_edge_px)
    const near = Math.max(above, below)

    if (near <= 0) return

    const speed = Math.ceil((Math.min(near, drag_edge_px) / drag_edge_px) * drag_scroll_px_max)
    this.nav.scrollTop += above > 0 ? -speed : speed
  }

  private latch(rising: boolean): void {
    const press = this.press
    const lifted = this.lifted
    const holding = press !== null && press.phase !== 'waiting'
    assert(holding && lifted !== null, 'only a held one latches')
    const held = press.held
    const { stand, reconcile } = this.wired.current
    const lifted_now = reconcile === undefined ? lifted : reconcile(lifted, held)
    const shown = this.shown?.filing ?? lifted_now
    let basis = reconcile === undefined ? shown : reconcile(shown, held)

    if (held.kind === 'project' && !basis.projects.some((one) => one.id === held.id)) {
      const project = shown.projects.find((one) => one.id === held.id)
      if (project !== undefined) basis = { ...basis, projects: [...basis.projects, project] }
    }

    const from = place_found(lifted_now, held)
    const current = place_found(basis, held) ?? place_fit(basis, held, this.at)
    this.lifted = lifted_now

    if (from !== null) this.from = from

    if (rising) {
      this.spring_to('rise', () => relist(this.nav, () => this.wired.current.rise()))
      this.at = current
      this.reveal(held, basis, null, true)
      return
    }

    if (press.phase !== 'dragging') {
      this.at = current
      this.reveal(held, basis, null, false)
      return
    }

    const hit = row_hit(this.nav, this.y)

    if (hit === null) {
      this.at = current
      this.reveal(held, basis, this.shown?.target ?? null, false)
      return
    }

    const over = place_over(basis, held, hit.over, hit.lower, stand)
    const nested = this.wired.current.flat === true && held.kind === 'project'
    const place = nested && over !== null && over.to !== null ? null : over
    this.at = place ?? current

    const target =
      hit.over.kind === 'project' && place !== null && place.to === hit.over.id && place.index === 0
        ? hit.over.id
        : null

    if (target !== null && this.wired.current.folded(target)) {
      this.spring_to(target, () => this.wired.current.unfold(target))
    } else {
      this.spring_to(null, () => {})
    }

    this.reveal(held, basis, target, false)
  }

  private reveal(held: Held, lifted: Filing, target: string | null, rising: boolean): void {
    const shown = this.shown
    const same =
      shown !== null &&
      shown.target === target &&
      shown.rising === rising &&
      places_same(place_of(shown.filing, held), this.at)

    if (same) return

    this.shown = { held, filing: filing_with(lifted, held, this.at), target, rising }
    this.show(this.shown)
  }

  private spring_to(key: string | null, open: () => void): void {
    if (this.spring?.key === key) return

    if (this.spring !== null) window.clearTimeout(this.spring.timer)

    this.spring = null

    if (key === null) return

    const timer = window.setTimeout(() => {
      this.spring = null
      open()
    }, drag_spring_ms)
    this.spring = { key, timer }
  }

  up(event: PointerEvent): void {
    if (this.press === null || event.pointerId !== this.press.pointer) return

    this.lift()
  }

  contact_ended(pointer: number, reason: EndReason): void {
    if (this.press === null || this.press.pointer !== pointer) return

    if (reason === 'up') this.lift()
    else this.end(false)
  }

  cancel(pointer: number): void {
    if (this.press === null || this.press.pointer !== pointer) return

    this.end(false)
  }

  private lift(): void {
    const press = this.press
    assert(press !== null, 'a lift ends a live press')
    this.dropped = press.phase !== 'waiting'
    window.setTimeout(() => (this.dropped = false), 0)
    this.end(true)
  }

  end(commit: boolean, quiet = false): void {
    const press = this.press

    if (press === null) return

    window.clearTimeout(press.timer)
    window.cancelAnimationFrame(this.frame)
    this.spring_to(null, () => {})
    this.press = null

    if (press.phase === 'waiting') return

    if (this.nav.hasPointerCapture(press.pointer)) this.nav.releasePointerCapture(press.pointer)

    const shown = this.shown
    const { from, at } = this
    this.shown = null
    this.lifted = null

    if (quiet) return

    const kept =
      commit && press.phase === 'dragging' && shown !== null && !places_same(from, at)
        ? shown
        : null
    const asked = commit && kept === null && press.phase === 'held'

    this.show(null, () => {
      if (kept !== null) this.keep(press.held, from, at, kept.filing)

      if (asked) this.wired.current.menu(press.held)
    })
  }

  private keep(held: Held, from: Place, at: Place, filing: Filing): void {
    const wiring = this.wired.current

    if (held.kind === 'project' && at.to !== null && wiring.folded(at.to)) wiring.unfold(at.to)

    wiring.place(held, from, at, filing)
  }

  context(event: Event): void {
    if (this.press && this.press.phase !== 'waiting') return event.preventDefault()

    const target = event.target as Element

    if (target.closest('.rail__menu') !== null) return event.preventDefault()

    const held = held_at(target)

    if (held === null) return

    event.preventDefault()
    this.end(false)
    this.wired.current.menu(held)
  }

  still(event: Event): void {
    const click = this.dropped && (event.type === 'click' || event.type === 'mousedown')

    if ((this.press && this.press.phase !== 'waiting') || click) event.preventDefault()

    if (click) event.stopPropagation()
  }
}

function held_at(target: Element): Held | null {
  const board = target.closest('.rail__link')?.closest<HTMLElement>('[data-board]')?.dataset.board

  if (board !== undefined) return { kind: 'board', id: board }

  const head = target.closest('.rail__project-open')?.closest<HTMLElement>('[data-project]')
  const project = head?.dataset.project
  return project === undefined ? null : { kind: 'project', id: project }
}

type Row = { element: HTMLElement; over: Over; held: boolean }

function rows_of(nav: HTMLElement): Row[] {
  const found = nav.querySelectorAll<HTMLElement>('[data-board], [data-project], [data-loose]')
  return [...found].flatMap((element): Row[] => {
    if (element.closest('.fold[data-open="false"]') !== null) return []

    const { board, project } = element.dataset
    const over: Over =
      board !== undefined
        ? { kind: 'board', id: board }
        : project !== undefined
          ? { kind: 'project', id: project }
          : { kind: 'loose' }
    const held = element.closest('[data-held]') !== null
    return [{ element, over, held }]
  })
}

function relist(nav: HTMLElement, change: () => void): void {
  const rows = () => (nav.isConnected ? glides_of(nav) : new Map<string, HTMLElement>())
  reflow(nav, rows, () => flushSync(change))
}

export function relist_within(inside: Element | null, change: () => void): void {
  const nav = inside?.closest<HTMLElement>('.rail__nav') ?? null

  if (nav === null) return change()

  relist(nav, change)
}

function glides_of(nav: HTMLElement): Map<string, HTMLElement> {
  const glides = new Map<string, HTMLElement>()

  for (const { element, over } of rows_of(nav)) {
    const row = over.kind === 'board' || over.kind === 'project' ? over.id : ''
    glides.set(`${over.kind}:${row}`, element)
  }

  for (const element of nav.querySelectorAll<HTMLElement>('[data-glide]')) {
    if (element.closest('.fold[data-open="false"]') === null) {
      glides.set(`glide:${element.dataset.glide}`, element)
    }
  }

  return glides
}

function row_hit(nav: HTMLElement, y: number): { over: Over; lower: boolean } | null {
  const rows = rows_of(nav)
  let hit: { row: Row; box: Box } | null = null

  for (const row of rows) {
    const box = box_standing(row.element, nav)

    if (box.height === 0) continue

    if (box.top > y) {
      hit ??= { row, box }
      break
    }

    hit = { row, box }
  }

  if (hit === null) return { over: { kind: 'end' }, lower: true }

  const { row, box } = hit

  if (row.held) return null

  if (y >= box.bottom && row === rows.at(-1)) return { over: { kind: 'end' }, lower: true }

  return { over: row.over, lower: y > box.top + box.height / 2 }
}

type Box = { top: number; bottom: number; height: number }

function box_standing(element: HTMLElement, nav: HTMLElement): Box {
  const top = laid_top(element, nav)
  const height = element.offsetHeight
  return { top, bottom: top + height, height }
}

function row_keys(event: KeyboardEvent, nav: HTMLElement, wiring: DragWiring): void {
  const asked = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')

  if (!asked) return drag_keys(event, nav, wiring)

  const held = held_at(event.target as Element)

  if (held === null) return

  event.preventDefault()
  wiring.menu(held)
}

function drag_keys(event: KeyboardEvent, nav: HTMLElement, wiring: DragWiring): void {
  const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
  const held = step === 0 || !event.altKey ? null : held_at(event.target as Element)

  if (held === null) return

  event.preventDefault()
  const own = (event.target as Element).closest<HTMLElement>('[data-board], [data-project]')
  const section = held.kind === 'project' ? own?.closest('section') : null
  const rows = rows_of(nav).filter(
    (row) => row.element === own || !(section?.contains(row.element) ?? false),
  )
  const from = place_found(wiring.filing, held)

  if (from === null) return

  const at = rows.findIndex((row) => row.element === own)
  assert(at >= 0, 'the focused one is a row of the list')

  for (let index = at + step; index >= 0 && index < rows.length; index += step) {
    for (const lower of step < 0 ? [true, false] : [false, true]) {
      const over = rows[index]!.over
      const near = over.kind === 'project' && step < 0 && wiring.folded(over.id)
      const found = place_over(wiring.filing, held, over, lower, wiring.stand)
      const place =
        near && found?.to === over.id ? place_last(wiring.filing, held, over.id) : found

      const nested = wiring.flat === true && held.kind === 'project' && place?.to !== null

      if (place === null || nested || places_same(place, from)) continue

      const change = () => {
        if (place.to !== null && wiring.folded(place.to)) wiring.unfold(place.to)

        wiring.place(held, from, place, filing_with(wiring.filing, held, place))
      }
      relist(nav, change)
      focus_held(nav, held)
      return
    }
  }
}

function focus_held(nav: HTMLElement, held: Held): void {
  const selector =
    held.kind === 'board'
      ? `[data-board="${held.id}"] .rail__link`
      : `[data-project="${held.id}"] .rail__project-open`
  nav.querySelector<HTMLElement>(selector)?.focus()
}
