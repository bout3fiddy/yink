// A finger dragged from a shape that a running script grabs (`board.grab`), or the Mac's hand.
// It is the canvas's own list of contacts that says what began and how it ended, so a drag and
// a tap agree on every contact.
//
// The Pencil always writes, and a finger laid down with it is a resting hand. A second finger
// is the canvas's pinch. Either of them cancels a drag, and a drag is told only once the finger
// has gone a little way or has lifted, so that the first finger of a pinch moves nothing.
//
// A finger dragged from a drawing whose script is not running starts it, as a tap does, and the
// script hears of that drag once it has said what it grabs. The Mac's hand only taps one awake:
// dragged from a drawing that is still, it pans, as it does from any other.

import type { Editor, VecLike } from 'tldraw'
import { contact_for_drawings, finger_uses_board } from './finger'
import { pencil_quiet_ms } from './block_scroll'
import { contacts_listen, type Contact, type Ending } from './contacts'
import type { Drag } from '../shared/board_script'

const begin_px = 4

// The second finger of a pinch lands this soon after the first, which may already have moved: a
// drawing is not started before then.
const pinch_ms = 100

// How long a script just started has to say what it grabs.
const wake_max_ms = 1000

// What can be taken hold of at a point of the page: a shape a script grabs, or a drawing whose
// script is not running, by the shape that carries it.
export type Grips = {
  under(point: VecLike): string | null
  asleep(point: VecLike): string | null
  start(script: string): void
  stop(script: string): void
}

// A script started by this contact may still be waking when the finger
// lifts. Only a target with a shape can start a drag or receive a cancel.
type Target = { phase: 'armed' | 'dragging'; id: string; woken: string | null }
type Grip =
  | { phase: 'asleep'; script: string }
  | { phase: 'waking' | 'released'; script: string; since_ms: number }
  | Target

type Held = { readonly contact: Contact; grip: Grip; at: VecLike }

// Whether a finger or the mouse is free for the drawing's own controls, as a tap on one is
// (`finger.ts`).
export function contact_free(editor: Editor, contact: Contact): boolean {
  const { target, primary, alone, button, type } = contact
  const on_canvas = target instanceof Element && target.closest('.tl-canvas') !== null
  return on_canvas && primary && alone && button === 0 && contact_for_drawings(editor, type)
}

class Drags {
  private held: Held | null = null

  // A pointer the canvas would pan under, and is not told of until it lifts.
  private taken: number | null = null
  private pen_at_ms = Number.NEGATIVE_INFINITY
  private frame = 0

  constructor(
    private readonly editor: Editor,
    private readonly grips: Grips,
    private readonly told: (drag: Drag) => void,
  ) {}

  listen(): () => void {
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    const container = this.editor.getContainer()
    const uncontact = contacts_listen({ began: this.began, ended: this.ended })
    window.addEventListener('pointermove', this.move, options)

    // After the window's listeners have said whose the contact is, before the canvas's own.
    for (const name of ['pointerdown', 'pointermove', 'pointerup'] as const) {
      container.addEventListener(name, this.keep, options)
    }

    return () => {
      uncontact()
      events.abort()
      this.drop()
    }
  }

  private tell(target: Target, phase: Drag['phase'], at: VecLike): void {
    const { x, y } = this.editor.screenToPage(at)
    this.told({ id: target.id, phase, x, y })
  }

  private began = (contact: Contact) => {
    if (contact.type === 'pen') this.pen_at_ms = contact.at_ms

    // A drag let go off the canvas, over the chat: its pointer is the canvas's own again.
    if (contact.id === this.taken) this.taken = null

    // Another contact: the canvas has a use for both, or the Pencil writes.
    if (this.held !== null) return this.drop()

    const resting = contact.at_ms - this.pen_at_ms < pencil_quiet_ms

    if (!contact_free(this.editor, contact) || (contact.type === 'touch' && resting)) return

    const { isPenMode } = this.editor.getInstanceState()
    const point = this.editor.screenToPage(contact)
    const id = this.grips.under(point)
    const waking = isPenMode || finger_uses_board(this.editor)
    if (id !== null) {
      this.held = { contact, at: contact, grip: { phase: 'armed', id, woken: null } }
    } else {
      const script = waking ? this.grips.asleep(point) : null
      if (script === null) return
      this.held = { contact, at: contact, grip: { phase: 'asleep', script } }
    }
    const taken = !isPenMode || this.editor.getCurrentToolId() === 'select'
    this.taken = taken ? contact.id : null
  }

  private keep = (event: PointerEvent) => {
    if (event.pointerId !== this.taken) return

    event.stopPropagation()

    if (event.type === 'pointerup') this.taken = null
  }

  private begin(target: Target, contact: Contact): void {
    if (target.phase === 'dragging') return
    target.phase = 'dragging'
    this.tell(target, 'start', contact)
  }

  // Wait out a possible pinch, then wait for the worker to name its grips.
  // Read the latest state on each frame in case the finger lifted meanwhile.
  private wake(held: Held, lifted = false): void {
    const now = performance.now()
    const { grip, contact } = held
    if (grip.phase === 'asleep' && (lifted || now - contact.at_ms >= pinch_ms)) {
      const phase = lifted ? 'released' : 'waking'
      held.grip = { phase, script: grip.script, since_ms: now }
      this.grips.start(grip.script)
    } else if (grip.phase === 'waking' && lifted) {
      grip.phase = 'released'
    }

    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0
      if (this.held !== held) return
      const waiting = held.grip
      if (waiting.phase === 'asleep') return this.wake(held)
      if ('id' in waiting) return
      const id = this.grips.under(this.editor.screenToPage(contact))

      if (id === null) {
        if (performance.now() - waiting.since_ms < wake_max_ms) this.wake(held)
        else this.rest()
        return
      }

      const target: Target = { phase: 'armed', id, woken: waiting.script }
      held.grip = target
      this.begin(target, contact)
      this.tell(target, waiting.phase === 'released' ? 'end' : 'move', held.at)
      if (waiting.phase === 'released') this.rest()
    })
  }

  // One move a frame, the newest: more than a screen shows would only wait in the script.
  private move = (event: PointerEvent) => {
    const held = this.held

    if (held === null || event.pointerId !== held.contact.id) return
    const { grip } = held
    if (grip.phase === 'released') return

    const { clientX: x, clientY: y } = event
    const far = Math.hypot(x - held.contact.x, y - held.contact.y) >= begin_px

    if (grip.phase !== 'dragging' && !far) return

    held.at = { x, y }

    if (!('id' in grip)) return this.wake(held)

    this.begin(grip, held.contact)
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0
      if (this.held === held) this.tell(grip, 'move', held.at)
    })
  }

  private ended = (ending: Ending) => {
    const held = this.held

    if (ending.contact.type === 'pen') this.pen_at_ms = performance.now()

    if (held === null || ending.contact.serial !== held.contact.serial) return

    if (ending.reason !== 'up') return this.drop()

    const { grip } = held
    if (!('id' in grip)) {
      const { x, y } = ending
      const still = Math.hypot(x - held.contact.x, y - held.contact.y) < begin_px
      held.at = { x, y }

      // A press that stayed still is a tap, which starts the script and is told as one.
      return still && grip.phase === 'asleep' ? this.rest() : this.wake(held, true)
    }

    this.begin(grip, held.contact)
    this.rest()
    this.tell(grip, 'end', ending)
  }

  private rest(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.held = null
  }

  // The contact is no drag any more. A script that has heard of it hears that it is over, and one
  // that it started is stopped: it was a resting hand, or a slow pinch, and no one's start.
  private drop(): void {
    const held = this.held
    this.rest()

    if (!held) return
    const { grip } = held
    if (grip.phase === 'dragging') {
      this.tell(grip, 'cancel', held.at)
      if (grip.woken !== null) this.grips.stop(grip.woken)
    } else if (grip.phase === 'waking') {
      this.grips.stop(grip.script)
    }
  }
}

// Tells of drags from what `grips` finds at a point of the page, until the returned stop.
export function drags_listen(
  editor: Editor,
  grips: Grips,
  told: (drag: Drag) => void,
): () => void {
  return new Drags(editor, grips, told).listen()
}
