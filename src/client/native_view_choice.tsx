import { useEffect, useMemo } from 'react'
import {
  atom,
  computed,
  react,
  TLDOCUMENT_ID,
  transact,
  useEditor,
  useValue,
  type Computed,
  type Editor,
  type TLShape,
  type TLShapeId,
} from 'tldraw'
import { assert } from '../shared/assert'
import { shape_is_guest } from '../shared/multiplayer'
import type { SceneTap, ViewState } from '../shared/scene_controls'
import {
  shape_view_read,
  shape_view_shown,
  view_after_choice,
  view_in_effect,
  views_controls_read,
  type ViewInEffect,
} from './native_views'
import { after_arrival } from './board_loading'
import { board_loading } from './board_store'
import { contacts_listen, type Contact } from './contacts'
import { contact_for_drawings } from './finger'
import { SwitchPlaced, type SwitchChoice } from './view_switch'
import { views_measure } from './views_measure'

const hit_margin_px = 10

export class NativeViewChoice {
  private readonly chosen = atom<ViewState>('native view chosen', {})
  private readonly mode = atom<'chosen' | 'rest'>('native view mode', 'chosen')
  private readonly effects = new WeakMap<Editor, Computed<ViewInEffect | null>>()
  private waiting: (() => void) | null = null

  effect(editor: Editor): ViewInEffect | null {
    let effect = this.effects.get(editor)

    if (effect === undefined) {
      effect = computed('native view', () => {
        const controls = views_controls_read(editor.store.get(TLDOCUMENT_ID)?.meta)

        if (controls === null) return null

        return view_in_effect(controls, this.chosen.get(), this.mode.get() === 'rest')
      })
      this.effects.set(editor, effect)
    }

    return effect.get()
  }

  choose(editor: Editor, control: string, value: string): boolean {
    const effect = this.effect(editor)
    const next = effect === null ? null : view_after_choice(effect, control, value)

    if (next === null) return false

    this.waiting?.()
    this.waiting = null
    const loading = board_loading(editor.store)

    if (loading !== null && !loading.whole.get()) {
      this.waiting = after_arrival(editor.store, () => {
        this.waiting = null
        this.chosen.set(next)
      })
      return true
    }

    loading?.finish()
    this.chosen.set(next)
    assert(this.effect(editor)?.state[control] === value, 'the chosen view is in effect')
    return true
  }

  readonly visibility = (shape: TLShape, editor: Editor): 'hidden' | 'inherit' => {
    if (this.mode.get() === 'rest' && shape_is_guest(shape)) return 'hidden'

    const effect = this.effect(editor)

    if (effect === null) return 'inherit'

    if (!shape_view_shown(shape_view_read(shape.meta, effect.controls), effect)) return 'hidden'

    if (shape.type === 'arrow' && arrow_end_hidden(editor, shape)) return 'hidden'

    return 'inherit'
  }

  at_rest<T>(render: () => T): T {
    assert(this.mode.get() === 'chosen', 'renders at rest do not nest')
    return transact(() => {
      this.mode.set('rest')

      try {
        return render()
      } finally {
        this.mode.set('chosen')
      }
    })
  }
}

function arrow_end_hidden(editor: Editor, arrow: TLShape): boolean {
  assert(arrow.type === 'arrow', 'only an arrow has ends')

  for (const binding of editor.getBindingsFromShape(arrow, 'arrow')) {
    const end = editor.getShape(binding.toId)

    if (end !== undefined && end.type !== 'arrow' && editor.isShapeHidden(end)) return true
  }

  return false
}

export function NativeViews({ choice }: { choice: NativeViewChoice }) {
  const editor = useEditor()
  const effect = useValue('native view', () => choice.effect(editor), [editor, choice])
  use_hidden_released(editor)
  use_hidden_measured(editor, effect !== null)
  use_taps(editor, choice)
  const switched = useMemo((): SwitchChoice | null => {
    if (effect === null) return null

    const choose = (control: string, value: string) => choice.choose(editor, control, value)
    return { controls: effect.controls, state: effect.state, choose }
  }, [editor, choice, effect])

  if (switched === null) return null

  const key = switched.controls.map((control) => control.id).join(' ')
  return <SwitchPlaced key={key} editor={editor} choice={switched} />
}

function use_hidden_released(editor: Editor): void {
  useEffect(
    () =>
      react('native hidden released', () => {
        const hidden = editor.getSelectedShapeIds().filter((id) => editor.isShapeHidden(id))

        if (hidden.length > 0) editor.deselect(...hidden)

        const editing = editor.getEditingShapeId()

        if (editing !== null && editor.isShapeHidden(editing)) editor.setEditingShape(null)
      }),
    [editor],
  )
}

function use_hidden_measured(editor: Editor, viewed: boolean): void {
  const whole = useValue('board whole', () => board_loading(editor.store)?.whole.get() ?? true, [
    editor,
  ])
  useEffect(() => (viewed && whole ? views_measure(editor) : undefined), [editor, viewed, whole])
}

function use_taps(editor: Editor, choice: NativeViewChoice): void {
  useEffect(() => {
    const container = editor.getContainer()

    let armed: 'idle' | { serial: number } = 'idle'

    return contacts_listen({
      began: (contact) => {
        armed = tap_possible(editor, choice, contact) ? { serial: contact.serial } : 'idle'
      },
      ended: (ending) => {
        if (armed === 'idle' || ending.contact.serial !== armed.serial) return

        armed = 'idle'

        if (!ending.tap) return

        if (!(ending.target instanceof Node) || !container.contains(ending.target)) return

        const tap = tap_find(editor, choice, { x: ending.x, y: ending.y })

        if (tap !== null) choice.choose(editor, tap.control, tap.value)
      },
    })
  }, [editor, choice])
}

function tap_possible(editor: Editor, choice: NativeViewChoice, contact: Contact): boolean {
  if (!contact.primary || !contact.alone || contact.button !== 0) return false

  if (choice.effect(editor) === null) return false

  const target = contact.target

  if (!(target instanceof Element) || !editor.getContainer().contains(target)) return false

  if (target.closest('.tl-canvas') === null) return false

  return contact_for_drawings(editor, contact.type)
}

function tap_find(
  editor: Editor,
  choice: NativeViewChoice,
  screen: { x: number; y: number },
): SceneTap | null {
  const effect = choice.effect(editor)

  if (effect === null) return null

  const shape = editor.getShapeAtPoint(editor.screenToPage(screen), {
    hitInside: true,
    hitLabels: true,
    margin: hit_margin_px / editor.getZoomLevel(),
  })

  if (shape === undefined) return null

  assert(!editor.isShapeHidden(shape), 'a hidden shape is never hit')
  const chain: TLShapeId[] = [
    shape.id,
    ...editor
      .getShapeAncestors(shape)
      .map((a) => a.id)
      .reverse(),
  ]

  for (const id of chain) {
    const tap = shape_view_read(editor.getShape(id)?.meta, effect.controls).tap

    if (tap !== null) return tap
  }

  return null
}
