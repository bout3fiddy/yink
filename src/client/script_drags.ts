import type { Editor, VecLike } from 'tldraw'
import { contact_for_drawings, finger_uses_board } from './finger'
import { pencil_quiet_ms } from './block_scroll'
import { contacts_listen, type Contact, type Ending } from './contacts'
import type { Drag } from '../shared/board_script'

const begin_px = 4

const pinch_ms = 100

const wake_max_ms = 1000

export type Grips = {
  under(point: VecLike): string | null
  asleep(point: VecLike): string | null
  start(script: string): void
  stop(script: string): void
}

type Target = { phase: 'armed' | 'dragging'; id: string; woken: string | null }
type Grip =
  | { phase: 'asleep'; script: string }
  | { phase: 'waking' | 'released'; script: string; since_ms: number }
  | Target

type Held = { readonly contact: Contact; grip: Grip; at: VecLike }

export function contact_free(editor: Editor, contact: Contact): boolean {
  const { target, primary, alone, button, type } = contact
  const on_canvas = target instanceof Element && target.closest('.tl-canvas') !== null
  return on_canvas && primary && alone && button === 0 && contact_for_drawings(editor, type)
}

class Drags {
  private held: Held | null = null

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

    if (contact.id === this.taken) this.taken = null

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

export function drags_listen(
  editor: Editor,
  grips: Grips,
  told: (drag: Drag) => void,
): () => void {
  return new Drags(editor, grips, told).listen()
}
