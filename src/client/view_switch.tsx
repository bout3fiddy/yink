import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import type { SceneControl, ViewState } from '../shared/scene_controls'
import { icon_check_small, icon_fold, icon_step_back, icon_step_next } from './icons'
import { Presence } from './motion'
import { use_scroll_ends } from './scroll_ends'
import { TitleSlotContext } from './title_slot'
import { Button } from './button'
import { SwitchRow } from './settings_parts'

const edge_px = 16

const scope_words = 'Changes this drawing on this screen only.'

export type SwitchChoice = {
  readonly controls: readonly SceneControl[]
  readonly state: ViewState
  readonly choose: (control: string, value: string) => boolean
}

export function SwitchPlaced({ editor, choice }: { editor: Editor; choice: SwitchChoice }) {
  const slot = useContext(TitleSlotContext)
  const [open, open_set] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const list_id = useId()
  const words = use_announcement(choice)
  const close = () => {
    open_set(false)
    canvas_focus(editor)
  }

  useEffect(() => {
    if (!open) return

    const pressed = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) open_set(false)
    }
    document.addEventListener('pointerdown', pressed, true)
    return () => document.removeEventListener('pointerdown', pressed, true)
  }, [open])

  const switched = (
    <div className="views" ref={root}>
      <SwitchPill
        choice={choice}
        open={open}
        list_id={list_id}
        press={() => (open ? close() : open_set(true))}
      />
      <Presence show={open}>
        <SwitchList editor={editor} choice={choice} id={list_id} close={close} />
      </Presence>
    </div>
  )
  return (
    <>
      {slot !== null && createPortal(switched, slot)}
      <p className="visually-hidden" role="status">
        {words}
      </p>
    </>
  )
}

function choice_alone(choice: SwitchChoice): SceneControl | null {
  const [first] = choice.controls
  assert(first !== undefined, 'a switch has a control')
  return choice.controls.length === 1 && first.kind === 'choice' ? first : null
}

type PillProps = { choice: SwitchChoice; open: boolean; list_id: string; press: () => void }

function SwitchPill({ choice, open, list_id, press }: PillProps) {
  const frame = useRef<HTMLDivElement>(null)
  const alone = choice_alone(choice)
  const shown = alone?.options.find((option) => option.value === choice.state[alone.id])
  assert(alone === null || shown !== undefined, 'a chosen value is one of its control')
  const name = alone === null ? 'Views' : `${alone.label}, ${shown?.label}`
  return (
    <div
      ref={frame}
      className="views__pill"
      onPointerDownCapture={(event) => pen_through(event, frame.current)}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="views__button"
        aria-label={`${name}. Views of this drawing`}
        aria-expanded={open}
        aria-controls={open ? list_id : undefined}
        onClick={press}
      >
        <span className="views__name">{shown?.label ?? 'Views'}</span>
        {icon_fold}
      </button>
    </div>
  )
}

type ListProps = { editor: Editor; choice: SwitchChoice; id: string; close: () => void }

function SwitchList({ editor, choice, id, close }: ListProps) {
  const list = useRef<HTMLDivElement>(null)
  const [left, left_set] = useState(0)
  const right = useValue('canvas right', () => editor.getViewportScreenBounds().maxX, [editor])
  useLayoutEffect(() => {
    const anchor = list.current?.closest('.views')
    assert(list.current !== null && anchor != null, 'the list hangs from the pill')
    const pill = anchor.getBoundingClientRect().left
    const room = right - edge_px - pill - list.current.offsetWidth
    left_set(Math.max(Math.min(room, 0), edge_px - pill))
  }, [right])
  useLayoutEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('button:enabled:not([tabindex="-1"])')
      ?.focus({ preventScroll: true })
  }, [])
  const picked = choice_alone(choice) === null ? () => {} : close
  return (
    <div className="views__place" ref={list} style={{ left }}>
      <SwitchFrame editor={editor} id={id} onEscape={close}>
        <SwitchRows choice={choice} picked={picked} />
      </SwitchFrame>
    </div>
  )
}

function use_announcement(choice: SwitchChoice): string {
  const [words, words_set] = useState('')
  const last = useRef<ViewState>(choice.state)
  useEffect(() => {
    const before = last.current
    last.current = choice.state
    const changed = choice.controls.find((control) => {
      return before[control.id] !== choice.state[control.id]
    })

    if (changed === undefined) return

    const index = changed.options.findIndex((o) => o.value === choice.state[changed.id])
    const option = changed.options[index]
    assert(option !== undefined, 'a chosen value is one of its control')
    const count = `${index + 1} of ${changed.options.length}`
    words_set(`${changed.label}, ${option.label}, ${count}. ${scope_words}`)
  }, [choice.state, choice.controls])
  return words
}

type FrameProps = {
  editor: Editor
  id: string
  onEscape: () => void
  children: React.ReactNode
}

function SwitchFrame({ editor, id, onEscape, children }: FrameProps) {
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = frame.current
    assert(element !== null, 'the frame is mounted')
    const mark = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Tab') editor.markEventAsHandled(event)
    }
    element.addEventListener('keydown', mark)
    element.addEventListener('keyup', mark)
    return () => {
      element.removeEventListener('keydown', mark)
      element.removeEventListener('keyup', mark)
    }
  }, [editor])
  const key_down = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Tab') return

    event.stopPropagation()

    if (event.key !== 'Escape' || event.defaultPrevented) return

    event.preventDefault()
    onEscape()
  }
  return (
    <div
      ref={frame}
      id={id}
      className="switch"
      role="group"
      aria-label="Views of this drawing"
      onPointerDownCapture={(event) => pen_through(event, frame.current)}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={key_down}
    >
      {children}
    </div>
  )
}

function canvas_focus(editor: Editor): void {
  const container = editor.getContainer()
  assert(container instanceof HTMLElement, 'the canvas has a container')
  container.focus({ preventScroll: true })
}

export function pen_through(event: ReactPointerEvent<HTMLElement>, frame: HTMLElement | null) {
  if (event.pointerType !== 'pen' || frame === null) return

  event.preventDefault()
  event.stopPropagation()
  const native = event.nativeEvent
  const target = native.target

  if (target instanceof Element && target.hasPointerCapture(native.pointerId)) {
    target.releasePointerCapture(native.pointerId)
  }

  const previous = frame.style.pointerEvents
  let below: Element | null
  frame.style.pointerEvents = 'none'

  try {
    below = document.elementFromPoint(native.clientX, native.clientY)
  } finally {
    frame.style.pointerEvents = previous
  }

  assert(below === null || !frame.contains(below), 'the press goes past the switch')
  below?.dispatchEvent(new PointerEvent('pointerdown', pointer_init(native)))
}

function pointer_init(native: PointerEvent): PointerEventInit {
  const { pointerId, pointerType, isPrimary, pressure, tiltX, tiltY, width, height } = native
  const { clientX, clientY, screenX, screenY, button, buttons } = native
  const { altKey, ctrlKey, metaKey, shiftKey } = native
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    pointerId,
    pointerType,
    isPrimary,
    pressure,
    tiltX,
    tiltY,
    width,
    height,
    clientX,
    clientY,
    screenX,
    screenY,
    button,
    buttons,
    altKey,
    ctrlKey,
    metaKey,
    shiftKey,
  }
}

const rows_per_page = 8
const radios_per_page = 12

function use_window(count: number, size: number, selected: number, label: string) {
  const current = Math.floor(selected / size)
  const [browsed, browse] = useState({ selected, page: current })

  if (browsed.selected !== selected) browse({ selected, page: current })

  const last = Math.max(0, Math.ceil(count / size) - 1)
  const page = Math.min(last, browsed.page)
  const show = (index: number) => browse({ selected, page: index })
  const pager = last > 0 && (
    <div className="switch__row" role="group" aria-label={label}>
      <Button
        kind="icon"
        className="switch__step"
        aria-label={`Previous ${label}`}
        disabled={page === 0}
        onClick={() => show(page - 1)}
      >
        {icon_step_back}
      </Button>
      <span className="switch__count">
        {page + 1} / {last + 1}
      </span>
      <Button
        kind="icon"
        className="switch__step"
        aria-label={`Next ${label}`}
        disabled={page === last}
        onClick={() => show(page + 1)}
      >
        {icon_step_next}
      </Button>
    </div>
  )
  return { start: page * size, pager, show }
}

type RowsProps = { choice: SwitchChoice; picked: () => void }

function SwitchRows({ choice, picked }: RowsProps) {
  const controls = choice.controls
  const { start, pager } = use_window(controls.length, rows_per_page, 0, 'controls')
  const alone = choice_alone(choice) !== null
  const held = use_scroll_ends<HTMLDivElement>('y', `${start}:${controls.length}`)
  return (
    <div className="switch__window scroll-ends" {...held.props}>
      {pager}
      {controls.slice(start, start + rows_per_page).map((control) => {
        const value = choice.state[control.id] ?? ''
        const props = { control, value, choose: choice.choose }

        if (control.kind === 'toggle') return <ToggleRow key={control.id} {...props} />

        if (control.kind === 'steps') return <StepsRow key={control.id} {...props} />

        return <ChoiceRow key={control.id} {...props} alone={alone} picked={picked} />
      })}
    </div>
  )
}

type RowProps = {
  control: SceneControl
  value: string
  choose: (control: string, value: string) => boolean
}

export function value_after_key(control: SceneControl, value: string, key: string) {
  const index = control.options.findIndex((option) => option.value === value)
  const last = control.options.length - 1
  assert(index >= 0, 'the value is one of the control')
  const moves: Record<string, number> = {
    ArrowRight: index + 1,
    ArrowDown: index + 1,
    ArrowLeft: index - 1,
    ArrowUp: index - 1,
    Home: 0,
    End: last,
  }
  const next = moves[key]

  if (next === undefined || next < 0 || next > last) return null

  return control.options[next]?.value ?? null
}

function RowLabel({ id, control }: { id: string; control: SceneControl }) {
  return (
    <span className="switch__label" id={id}>
      {control.label}
    </span>
  )
}

function use_radio_focus() {
  const group = useRef<HTMLDivElement>(null)
  const pending = useRef<string | null>(null)
  const focus = (value: string) => {
    const button = group.current?.querySelector<HTMLButtonElement>(`[data-value="${value}"]`)
    pending.current = button ? null : value
    button?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (pending.current !== null) focus(pending.current)
  })
  return { group, focus }
}

type ChoiceProps = RowProps & { alone: boolean; picked: () => void }

function ChoiceRow({ control, value, choose, alone, picked }: ChoiceProps) {
  const label_id = useId()
  const selected = useMemo(
    () => control.options.findIndex((o) => o.value === value),
    [control, value],
  )
  const { start, pager, show } = use_window(
    control.options.length,
    radios_per_page,
    selected,
    `options: ${control.label}`,
  )
  const { group, focus } = use_radio_focus()
  const keyed = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = (event.target as HTMLElement).closest('button')?.dataset.value

    if (from === undefined) return

    const next = value_after_key(control, from, event.key)

    if (next === null) return

    event.preventDefault()
    focus(next)

    if (next === value) show(Math.floor(selected / radios_per_page))

    choose(control.id, next)
  }
  return (
    <div
      className="switch__choice"
      ref={group}
      role="radiogroup"
      aria-label={alone ? control.label : undefined}
      aria-labelledby={alone ? undefined : label_id}
      onKeyDown={keyed}
    >
      {!alone && <RowLabel id={label_id} control={control} />}
      {pager}
      {control.options.slice(start, start + radios_per_page).map((option, i) => {
        const checked = option.value === value
        const selected_here = selected >= start && selected < start + radios_per_page
        return (
          <ChoiceOption
            key={option.value}
            option={option}
            checked={checked}
            tabbable={checked || (!selected_here && i === 0)}
            press={() => {
              choose(control.id, option.value)
              picked()
            }}
          />
        )
      })}
    </div>
  )
}

type OptionProps = {
  option: SceneControl['options'][number]
  checked: boolean
  tabbable: boolean
  press: () => void
}

function ChoiceOption({ option, checked, tabbable, press }: OptionProps) {
  return (
    <Button
      kind="row"
      role="radio"
      className="switch__option"
      aria-checked={checked}
      tabIndex={tabbable ? 0 : -1}
      data-value={option.value}
      onClick={press}
    >
      <span className="switch__text">{option.label}</span>
      {checked && icon_check_small}
    </Button>
  )
}

function StepsRow({ control, value, choose }: RowProps) {
  const label_id = useId()
  const index = control.options.findIndex((option) => option.value === value)
  const option = control.options[index]
  assert(option !== undefined, 'the value is one of the steps')
  const go = (key: string) => {
    const next = value_after_key(control, value, key)

    if (next !== null) choose(control.id, next)

    return next !== null
  }
  const keyed = (event: KeyboardEvent<HTMLDivElement>) => {
    if (go(event.key)) event.preventDefault()
  }
  return (
    <div className="switch__steps" role="group" aria-labelledby={label_id} onKeyDown={keyed}>
      <RowLabel id={label_id} control={control} />
      <div className="switch__row">
        <Button
          kind="icon"
          className="switch__step"
          aria-label={`Back: ${control.label}`}
          disabled={index === 0}
          onClick={() => go('ArrowLeft')}
        >
          {icon_step_back}
        </Button>
        <span className="switch__now" aria-live="off">
          {option.label}
          <span className="switch__count">
            {index + 1} of {control.options.length}
          </span>
        </span>
        <Button
          kind="icon"
          className="switch__step"
          aria-label={`Next: ${control.label}`}
          disabled={index === control.options.length - 1}
          onClick={() => go('ArrowRight')}
        >
          {icon_step_next}
        </Button>
      </div>
    </div>
  )
}

function ToggleRow({ control, value, choose }: RowProps) {
  const on = value === 'on'
  assert(on || value === 'off', 'a toggle is on or off')
  return (
    <SwitchRow
      on={on}
      className="switch__toggle"
      onToggle={() => choose(control.id, on ? 'off' : 'on')}
    >
      <span className="switch__text">{control.label}</span>
    </SwitchRow>
  )
}
