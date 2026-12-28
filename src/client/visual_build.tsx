// The smaller parts a visual is built of, and those that set and send. What the person sets is
// kept in the visual's own state; only Ask and Send reach the agent, as a message from the
// person, and a Send always shows the words it would send before it is pressed.

import { useContext, useId, useState, type CSSProperties, type ReactNode } from 'react'
import { useStateStore } from '@json-render/react'
import { picture_src } from '../shared/board_picture'
import { drawn_says_max } from '../shared/drawn_asks'
import { place_named, type ShapeComment } from '../shared/shape_comments'
import { Button } from './button'
import { keys_kept } from './chat_inline'
import { DrawnReplies, type DrawnReply } from './drawn_reply'
import { icon_done, icon_recenter, icon_send } from './icons'
import { PlaceGo, use_place_press } from './place_context'
import { SwitchRow } from './settings_parts'
import { visual_icon } from './visual_icon'
import type { PartProps, VisualDrawn } from './visual_catalog'
import { text_filled } from './visual_live'
import { YesLine, YesTold } from './yes_rows'

export function BoxPart({ children, ...props }: PartProps<'Box'> & { children: ReactNode }) {
  const { direction = 'down', gap = 'medium', align, ground, grow } = props
  return (
    <div
      className="visual-box"
      data-direction={direction}
      data-gap={gap}
      data-align={align}
      data-ground={ground === undefined ? undefined : ground === 'well' ? 'well' : 'tone'}
      data-tone={ground === undefined || ground === 'well' ? undefined : ground}
      data-grow={grow === true}
    >
      {children}
    </div>
  )
}

export function GridPart({
  columns,
  gap = 'medium',
  children,
}: PartProps<'Grid'> & { children: ReactNode }) {
  return (
    <div className="visual-grid" data-columns={columns} data-gap={gap}>
      {children}
    </div>
  )
}

export function PicturePart({ hash, alt, of }: PartProps<'Picture'>) {
  const session = useContext(DrawnReplies)?.session ?? null
  const [lost, lost_set] = useState(false)
  // One that does not come says what it showed, not the browser's mark for a broken picture.
  if (session === null || lost) return <p className="visual-words" data-quiet="true">{alt}</p>
  return (
    <PlaceOf alt={alt} of={of}>
      <img
        className="visual-picture"
        src={picture_src(session, hash)}
        alt={alt}
        loading="lazy"
        onError={() => lost_set(true)}
      />
    </PlaceOf>
  )
}

// A picture or drawing of a piece of a canvas is pressed to go to that piece, as a place named
// in a sentence is. Of nothing, or where there is no way to go, it is only looked at.
type PlaceOfProps = { alt: string; of: string | undefined; children: ReactNode }

export function PlaceOf({ alt, of, children }: PlaceOfProps) {
  const place = of === undefined ? null : place_named(alt, of)
  return place === null ? <>{children}</> : <PlacePressed place={place}>{children}</PlacePressed>
}

function PlacePressed({ place, children }: { place: ShapeComment; children: ReactNode }) {
  const { press, lost } = use_place_press(place)
  if (press === null) return <>{children}</>
  return (
    <button
      type="button"
      className="visual-place"
      aria-label={`Show on the canvas: ${place.text}${lost ?? ''}`}
      onClick={press}
      onKeyDown={keys_kept}
    >
      {children}
      <span className="visual-place__go" aria-hidden="true">
        {lost !== null && <small>{lost.replace(/^, /u, '')}</small>}
        {icon_recenter}
      </span>
    </button>
  )
}

// Anything drawn, pressed to choose it. Where its place holds a list, any number are chosen.
export function OptionPart({
  bind,
  value,
  label,
  children,
}: PartProps<'Option'> & { children: ReactNode }) {
  const { get, set } = useStateStore()
  const held = get(bind)
  const many = Array.isArray(held)
  const on = many ? held.includes(value) : held === value
  const press = () => {
    if (!many) return set(bind, value)
    set(bind, on ? held.filter((one) => one !== value) : [...held, value])
  }
  return (
    <button
      type="button"
      className="visual-option"
      role={many ? 'checkbox' : 'radio'}
      aria-checked={on}
      aria-label={label ?? value}
      onClick={press}
    >
      {/* It is pressed to choose it, so nothing inside goes anywhere. */}
      <PlaceGo.Provider value={null}>{children}</PlaceGo.Provider>
      <span className="visual-option__tick" aria-hidden="true">
        {on && icon_done}
      </span>
    </button>
  )
}

export function CheckPart({ label, bind, note }: PartProps<'Check'>) {
  const { get, set } = useStateStore()
  const on = get(bind) === true
  return (
    <SwitchRow on={on} label={label} className="visual-check" onToggle={() => set(bind, !on)}>
      <span className="visual-check__words">
        {label}
        {note && <small>{note}</small>}
      </span>
    </SwitchRow>
  )
}

const field_length_max = 1_000

export function FieldPart({ label, bind, hint, lines = 1, number }: PartProps<'Field'>) {
  const { get, set } = useStateStore()
  const id = useId()
  const held = get(bind)
  const look = {
    id,
    className: 'visual-field__well',
    placeholder: hint,
    maxLength: field_length_max,
    value: typeof held === 'string' || typeof held === 'number' ? String(held) : '',
    onKeyDown: keys_kept,
  }
  return (
    <div className="visual-field">
      <label htmlFor={id}>{label}</label>
      {lines > 1 ? (
        <textarea {...look} rows={lines} onChange={(event) => set(bind, event.target.value)} />
      ) : (
        <input
          {...look}
          type="text"
          autoComplete="off"
          inputMode={number ? 'decimal' : 'text'}
          onChange={(event) => set(bind, event.target.value)}
        />
      )}
    </div>
  )
}

export function SliderPart({ label, bind, min, max, step = 1, said }: PartProps<'Slider'>) {
  const { get, set } = useStateStore()
  const id = useId()
  const held = Number(get(bind) ?? min)
  const value = Number.isFinite(held) ? Math.min(max, Math.max(min, held)) : min
  const told = said ?? value.toLocaleString('en-US')
  const share = { '--share': (value - min) / (max - min) } as CSSProperties
  return (
    <div className="visual-slider">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{told}</output>
      <input
        id={id}
        type="range"
        {...{ min, max, step, value }}
        style={share}
        aria-valuetext={told}
        onKeyDown={keys_kept}
        onChange={(event) => set(bind, Number(event.target.value))}
      />
    </div>
  )
}

export function ButtonPart({ of, set: sets, ...look }: PartProps<'Button'>) {
  const { update } = useStateStore()
  const place = of === undefined ? null : place_named(look.label, of)
  if (place !== null) return <PlaceButton place={place} {...look} />
  return <ButtonDrawn {...look} press={() => update(sets ?? {})} />
}

type ButtonLook = Pick<PartProps<'Button'>, 'label' | 'icon' | 'quiet'>

function ButtonDrawn({ label, icon, quiet, press }: ButtonLook & { press: () => void }) {
  return (
    <Button
      kind={quiet ? 'quiet' : 'action'}
      className="visual-button"
      onClick={press}
      onKeyDown={keys_kept}
    >
      {icon && visual_icon(icon)}
      {label}
    </Button>
  )
}

// Goes where a link in the answer would, from any board. Where there is no way to go, there is
// no button: one that did nothing is what it replaced.
function PlaceButton({ place, label, ...look }: ButtonLook & { place: ShapeComment }) {
  const { press, lost } = use_place_press(place)
  if (press === null) return null
  return <ButtonDrawn {...look} label={`${label}${lost ?? ''}`} press={press} />
}

// Sends once: while one is on its way nothing is pressed again. Refused, it can be.
function use_sending(reply: DrawnReply | null) {
  const [sending, sending_set] = useState(false)
  const send = async (ask: string, said: string) => {
    if (reply?.at !== 'waits' || reply.send === null || sending) return
    sending_set(true)
    await reply.send(ask, said)
    sending_set(false)
  }
  return { sending, send }
}

export function AskPart({ ask, head }: PartProps<'Ask'> & { head: boolean }) {
  const reply = useContext(DrawnReplies)
  const { sending, send } = use_sending(reply)
  const told = reply?.told?.ask === ask ? reply.told : null
  const asks = [{ text: ask }]
  if (reply?.at !== 'waits') {
    const picks = told === null ? null : [told.said === 'Yes' ? 0 : 1]
    return head ? <YesTold asks={asks} picks={picks} when={told?.when ?? null} /> : null
  }
  return (
    <div className="yes" role="group" aria-label="A question for you" aria-busy={sending}>
      <YesLine
        ask={asks[0]!}
        pick={null}
        press={(pick) => void send(ask, pick === 0 ? 'Yes' : 'No')}
      />
    </div>
  )
}

type SendProps = PartProps<'Send'> & { head: boolean } & Pick<VisualDrawn, 'optional' | 'labels'>

export function SendPart({ ask, says, label, head, optional, labels }: SendProps) {
  const reply = useContext(DrawnReplies)
  const { state } = useStateStore()
  const { sending, send } = use_sending(reply)
  const { text, blank } = text_filled(says, state)
  const words = text.replace(/[ \t]+/gu, ' ').replace(/ ([,.;])/gu, '$1').trim()
  const wants = [...new Set(blank.filter((place) => !optional.has(place)))]
  const question = head && <p className="visual-send__ask">{ask}</p>

  if (reply?.at !== 'waits') {
    const told = head && reply?.told?.ask === ask ? reply.told : null
    return (
      <div className="visual-send">
        {question}
        {told && (
          <>
            <p className="visual-send__told">
              {icon_done}
              <span>{told.said}</span>
            </p>
            <p className="yes__note">{told.when}</p>
          </>
        )}
      </div>
    )
  }

  const unnamed = wants.filter((place) => !labels.has(place)).length > 0
  const named = wants.flatMap((place) => labels.get(place) ?? [])
  const wanted = [...(unnamed ? ['a choice'] : []), ...named].join(', ')
  const long = words.length > drawn_says_max
  const ready = wants.length === 0 && words !== '' && !long && !sending
  const shown = wants.length > 0 ? `Still needs ${wanted}` : long ? 'Too long to send' : words
  const press = () => void send(ask, words)
  return (
    <div className="visual-send" aria-busy={sending}>
      {question}
      <div className="visual-send__line">
        {(!ready || shown !== label) && (
          <p
            className="visual-send__says"
            data-ready={wants.length === 0 && !long}
            aria-live="polite"
          >
            {shown}
          </p>
        )}
        {label === undefined ? (
          <Button kind="send" aria-label={`Send: ${words}`} disabled={!ready} onClick={press}>
            {icon_send}
          </Button>
        ) : (
          <Button kind="action" disabled={!ready} onClick={press}>
            {icon_send}
            {label}
          </Button>
        )}
      </div>
    </div>
  )
}
