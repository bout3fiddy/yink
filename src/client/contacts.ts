import { assert } from '../shared/assert'

export const tap_slop_px = 8
export const tap_duration_ms_max = 500

export const contacts_live_max = 16

export type Contact = {
  readonly serial: number
  readonly id: number
  readonly type: string
  readonly primary: boolean
  readonly button: number
  readonly x: number
  readonly y: number
  readonly at_ms: number
  readonly target: unknown

  readonly alone: boolean
  readonly moved: boolean
}

export type ContactsState = { readonly live: readonly Contact[]; readonly serial_next: number }

export type ContactEvent =
  | {
      readonly kind: 'down'
      readonly id: number
      readonly type: string
      readonly primary: boolean
      readonly button: number
      readonly x: number
      readonly y: number
      readonly at_ms: number
      readonly target: unknown
    }
  | { readonly kind: 'move'; readonly id: number; readonly x: number; readonly y: number }
  | {
      readonly kind: 'up'
      readonly id: number
      readonly x: number
      readonly y: number
      readonly at_ms: number
      readonly target: unknown
    }
  | { readonly kind: 'cancel'; readonly id: number }
  | { readonly kind: 'reset' }

export type EndReason = 'up' | 'cancel' | 'superseded' | 'reset' | 'overflow'

export type Ending = {
  readonly contact: Contact
  readonly reason: EndReason

  readonly tap: boolean
  readonly x: number
  readonly y: number
  readonly target: unknown
  readonly end_ms?: number
}

export type ContactsStep = {
  readonly state: ContactsState
  readonly began: Contact | null
  readonly ended: readonly Ending[]
}

export const contacts_none: ContactsState = { live: [], serial_next: 1 }

function ending(contact: Contact, reason: EndReason): Ending {
  assert(reason !== 'up', 'a lift says where it lifted')
  return { contact, reason, tap: false, x: contact.x, y: contact.y, target: null }
}

function far(contact: Contact, x: number, y: number): boolean {
  return Math.hypot(x - contact.x, y - contact.y) > tap_slop_px
}

function down(
  state: ContactsState,
  event: ContactEvent & { kind: 'down' },
  video_active: boolean,
): ContactsStep {
  const stale = (contact: Contact) =>
    contact.id === event.id || (event.primary && contact.type === event.type)
  const ended = state.live.filter(stale).map((contact) => ending(contact, 'superseded'))
  let kept = state.live.filter((contact) => !stale(contact))

  if (kept.length === contacts_live_max) {
    const oldest = kept[0]
    assert(oldest !== undefined, 'a full list has an oldest contact')
    ended.push(ending(oldest, 'overflow'))
    kept = kept.slice(1)
  }

  const { id, type, primary, button, x, y, at_ms, target } = event
  const began: Contact = {
    serial: state.serial_next,
    id, type, primary, button, x, y, at_ms, target,
    alone: kept.length === 0 && !(video_active && type === 'touch'),
    moved: false,
  }
  const live = [...kept.map((contact) => ({ ...contact, alone: false })), began]
  assert(live.length <= contacts_live_max, 'live contacts are bounded')
  return { state: { live, serial_next: state.serial_next + 1 }, began, ended }
}

function up(state: ContactsState, event: ContactEvent & { kind: 'up' }): ContactsStep {
  const contact = state.live.find((candidate) => candidate.id === event.id)

  if (contact === undefined) return { state, began: null, ended: [] }

  const { x, y, target } = event
  const brief = event.at_ms - contact.at_ms <= tap_duration_ms_max
  const tap = contact.alone && !contact.moved && !far(contact, x, y) && brief
  const live = state.live.filter((candidate) => candidate !== contact)
  assert(live.length === state.live.length - 1, 'a lift ends one contact')
  const ended: Ending[] = [{ contact, reason: 'up', tap, x, y, target, end_ms: event.at_ms }]
  return { state: { ...state, live }, began: null, ended }
}

export function contacts_step(
  state: ContactsState,
  event: ContactEvent,
  video_active = false,
): ContactsStep {
  assert(state.live.length <= contacts_live_max, 'live contacts are bounded')

  if (event.kind === 'down') return down(state, event, video_active)

  if (event.kind === 'up') return up(state, event)

  if (event.kind === 'reset') {
    const ended = state.live.map((contact) => ending(contact, 'reset'))
    return { state: { ...state, live: [] }, began: null, ended }
  }

  const contact = state.live.find((candidate) => candidate.id === event.id)

  if (contact === undefined) return { state, began: null, ended: [] }

  if (event.kind === 'cancel') {
    const live = state.live.filter((candidate) => candidate !== contact)
    return { state: { ...state, live }, began: null, ended: [ending(contact, 'cancel')] }
  }

  if (contact.moved || !far(contact, event.x, event.y)) return { state, began: null, ended: [] }

  const live = state.live.map((candidate) =>
    candidate === contact ? { ...contact, moved: true } : candidate,
  )
  return { state: { ...state, live }, began: null, ended: [] }
}

export type ContactsListener = {
  readonly began?: (contact: Contact) => void
  readonly ended?: (ending: Ending) => void
}

type VideoContact = { readonly id: number; readonly type: string }
const listeners = new Set<ContactsListener>()
let state = contacts_none
let video_live: VideoContact[] = []
let video_serial = 0
let stop: (() => void) | null = null

function video_clear_stale(id: number, type: string, primary: boolean): void {
  video_live = video_live.filter((one) => one.id !== id && !(primary && one.type === type))
}

function video_down(id: number, type: string, primary: boolean): void {
  video_clear_stale(id, type, primary)
  if (video_live.length >= contacts_live_max) video_live = video_live.slice(1)
  video_live.push({ id, type })
  state = {
    ...state,
    live: state.live.map((contact) =>
      contact.type === 'touch' ? { ...contact, alone: false } : contact,
    ),
  }
  video_serial += 1
  assert(video_live.length <= contacts_live_max, 'live video contacts are bounded')
}

function video_end(id: number): void {
  video_live = video_live.filter((one) => one.id !== id)
}

function feed(event: ContactEvent): void {
  const step = contacts_step(state, event, video_live.length > 0)
  state = step.state

  for (const ended of step.ended) {
    for (const listener of [...listeners]) listener.ended?.(ended)
  }

  if (step.began !== null) {
    for (const listener of [...listeners]) listener.began?.(step.began)
  }
}

function window_listen(): () => void {
  const events = new AbortController()
  const options = { capture: true, signal: events.signal }
  const on = (name: string, handle: (event: PointerEvent) => void) =>
    window.addEventListener(name, handle as EventListener, options)

  on('pointerdown', (event) => {
    const { pointerId: id, pointerType: type, isPrimary: primary, button, target } = event
    if (target instanceof HTMLVideoElement) {
      video_down(id, type, primary)
      return
    }

    video_clear_stale(id, type, primary)
    const { clientX: x, clientY: y, timeStamp: at_ms } = event
    feed({ kind: 'down', id, type, primary, button, x, y, at_ms, target })
  })
  on('pointermove', (event) => {
    feed({ kind: 'move', id: event.pointerId, x: event.clientX, y: event.clientY })
  })
  on('pointerup', (event) => {
    video_end(event.pointerId)
    const { pointerId: id, clientX: x, clientY: y, timeStamp: at_ms, target } = event
    feed({ kind: 'up', id, x, y, at_ms, target })
  })
  on('pointercancel', (event) => {
    video_end(event.pointerId)
    feed({ kind: 'cancel', id: event.pointerId })
  })

  on('lostpointercapture', (event) => {
    if (event.buttons === 0) {
      video_end(event.pointerId)
      feed({ kind: 'cancel', id: event.pointerId })
    }
  })
  const reset = () => {
    video_live = []
    feed({ kind: 'reset' })
  }

  if (window.parent === window) window.addEventListener('blur', reset, { signal: events.signal })
  window.addEventListener('pagehide', reset, options)
  document.addEventListener('visibilitychange', reset, options)
  return () => events.abort()
}

export function contacts_listen(listener: ContactsListener): () => void {
  assert(!listeners.has(listener), 'a listener listens once')
  listeners.add(listener)
  stop ??= window_listen()

  return () => {
    listeners.delete(listener)

    if (listeners.size > 0 || stop === null) return

    stop()
    stop = null
    state = contacts_none
    video_live = []
  }
}

export function contact_still(serial: number): boolean {
  return state.live.some((one) => one.serial === serial && one.alone && !one.moved)
}

export function contact_touch_alone(): boolean {
  if (video_live.length > 0) return false
  if (state.live.length === 0) return true
  const touch = state.live[0]!
  return state.live.length === 1 && touch.type === 'touch' && touch.alone && !touch.moved
}

export function contact_video_serial(): number {
  return video_serial
}

let tap_clicking = false
let tap_at_ms: number | null = null
export const button_tap_clicking = () => tap_clicking
export const button_tap_started_ms = () => tap_at_ms

export function button_tap_click(click: () => void, at_ms?: number): void {
  const prev = tap_clicking
  const prev_at_ms = tap_at_ms
  tap_clicking = true
  tap_at_ms = at_ms ?? null
  try {
    click()
  } finally {
    tap_clicking = prev
    tap_at_ms = prev_at_ms
  }
}

let touch_serial = 0
export const contact_touch_serial = () => touch_serial

export function contact_touch_note(): void {
  touch_serial += 1
}

let recovering_click: number | null = null
export const touch_recovery_clicking = () => recovering_click

export function touch_recovery_click(click: () => void, serial: number): void {
  const prev = recovering_click
  recovering_click = serial
  try {
    click()
  } finally {
    recovering_click = prev
  }
}

function inert_within(button: HTMLElement): boolean {
  const around = button.closest?.('[inert]')
  if (!around) return false
  if ((around as HTMLElement).inert === true) return true
  return typeof around.hasAttribute === 'function' && around.hasAttribute('inert')
}

export function button_taps(root: HTMLElement) {
  type Tap = { phase: 'idle' } | { phase: 'armed'; button: HTMLElement; at_ms: number }
  const idle: Tap = { phase: 'idle' }
  const pressed = 'button, [data-kind="word"]'
  let tap_state: Tap = idle
  const stop = contacts_listen({
    began: () => { tap_state = idle },
    ended: ({ contact, tap, x, y }) => {
      if (!tap || contact.type !== 'touch' || !contact.primary || contact.button !== 0) return
      if (!(contact.target instanceof Element)) return
      const button = contact.target.closest<HTMLElement>(pressed)
      if (!button || !root.contains(button) || button.matches(':disabled')) return
      if (inert_within(button)) return
      if (button === document.elementFromPoint(x, y)?.closest(pressed)) {
        tap_state = { phase: 'armed', button, at_ms: contact.at_ms }
      }
    },
  })
  const lift = (event: TouchEvent) => {
    if (tap_state.phase === 'idle') return
    const { button, at_ms } = tap_state
    tap_state = idle
    if (!event.cancelable || event.touches.length) return
    if (!(event.target instanceof Node) || !button.contains(event.target)) return
    if (inert_within(button)) return
    event.preventDefault()
    button_tap_click(() => button.click(), at_ms)
  }
  root.addEventListener('touchend', lift, { passive: false })
  return () => {
    root.removeEventListener('touchend', lift)
    stop()
  }
}

export const lift_slack_px = 24

let touch_epoch = 0
let touch_watchers = 0
let touch_dispatch: typeof EventTarget.prototype.dispatchEvent | null = null

function touch_epochs(): () => void {
  if (touch_dispatch === null) {
    const dispatch = EventTarget.prototype.dispatchEvent
    touch_dispatch = dispatch
    EventTarget.prototype.dispatchEvent = function (this: EventTarget, event: Event): boolean {
      if (event.type === 'touchstart') touch_epoch += 1
      return dispatch.call(this, event)
    }
  }
  touch_watchers += 1
  let watching = true
  return () => {
    if (!watching) return
    watching = false
    touch_watchers -= 1
    if (touch_watchers > 0) return
    if (touch_dispatch !== null) EventTarget.prototype.dispatchEvent = touch_dispatch
    touch_dispatch = null
    touch_epoch = 0
  }
}

export function lift_presses(button: HTMLButtonElement): () => void {
  let down: { id: number; x: number; y: number; at_ms: number } | null = null
  let alone = false
  let video = 0
  let epoch = 0
  const events = new AbortController()
  const { signal } = events
  const can_listen =
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof document.addEventListener === 'function'
  const stop_contacts = can_listen
    ? contacts_listen({
        began: () => {
          if (down !== null) alone = false
        },
        ended: ({ contact, reason }) => {
          if (reason !== 'up' && contact.type === 'touch') down = null
        },
      })
    : touch_epochs()
  const began = (event: TouchEvent) => {
    const touch = event.changedTouches[0]
    const lone = event.touches.length === 1 && touch !== undefined && !button.disabled
    down = lone
      ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, at_ms: event.timeStamp }
      : null
    alone = down !== null && contact_touch_alone()
    video = contact_video_serial()
    epoch = touch_epoch
  }
  const lifted = (event: TouchEvent) => {
    const from = down
    down = null
    const touch = [...event.changedTouches].find((one) => one.identifier === from?.id)
    if (from === null || touch === undefined || !event.cancelable || button.disabled) return
    if (event.touches.length > 0 || !alone || video !== contact_video_serial()) return
    if (!can_listen && epoch !== touch_epoch) return
    if (inert_within(button)) return

    const { clientX: x, clientY: y } = touch
    if (x < button.getBoundingClientRect().left) return
    if (Math.hypot(x - from.x, y - from.y) > lift_slack_px && !box_near(button, x, y)) return

    event.preventDefault()
    button_tap_click(() => button.click(), from.at_ms)
    const field = document.activeElement
    if (field instanceof HTMLElement && field.isContentEditable) field.blur()
  }
  button.addEventListener('touchstart', began, { passive: true, signal })
  button.addEventListener('touchend', lifted, { passive: false, signal })
  button.addEventListener('touchcancel', () => (down = null), { passive: true, signal })
  return () => {
    events.abort()
    stop_contacts()
  }
}

function box_near(button: HTMLElement, x: number, y: number): boolean {
  const box = button.getBoundingClientRect()
  const beside = x >= box.left && x <= box.right + lift_slack_px
  return beside && y >= box.top - lift_slack_px && y <= box.bottom + lift_slack_px
}
