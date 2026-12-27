// The few pieces Settings is made of: a named section, a row that opens something, a row that
// is one of a few choices, a switch, and a page under Settings with its way back. Rows are
// plain lines of a list: a name, what it is set to, and a chevron or a tick.

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { icon_back, icon_check_small, icon_row_opens } from './icons'
import { BoardsOpen } from './boards_open'
import { Button } from './button'
import { KeptWords, type Kept } from './kept_words'

export function Section({ name, children }: { name: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="settings__part" aria-labelledby={id}>
      {/* Its head glides with the rows of a list that changes about it (use_relisted). */}
      <h2 className="settings__head" id={id} data-reflow={`head ${name}`}>
        {name}
      </h2>
      {children}
    </section>
  )
}

type RowProps = { name: string; value?: string; icon?: ReactNode; onOpen: () => void }

export function OpenRow({ name, value, icon, onOpen }: RowProps) {
  return (
    <Button kind="row" className="settings__row" onClick={onOpen}>
      {icon !== undefined && <span className="settings__row-icon">{icon}</span>}
      <span className="settings__row-name">{name}</span>
      {value !== undefined && <span className="settings__row-value">{value}</span>}
      <span className="settings__row-end">{icon_row_opens}</span>
    </Button>
  )
}

// A line that only says something: a name and what it is.
export function SaidRow({ name, value }: { name: string; value: string }) {
  return (
    <div className="settings__said">
      <span className="settings__row-name">{name}</span>
      <span className="settings__row-value">{value}</span>
    </div>
  )
}

type ChoiceProps<Value extends string> = {
  name: string
  chosen: Value | null
  words: Readonly<Record<Value, string>>
  onChoose: (value: Value) => void
}

// One of a few: the chosen one has the tick.
export function Choices<Value extends string>(props: ChoiceProps<Value>) {
  const { name, chosen, words, onChoose } = props
  const values = Object.keys(words) as Value[]
  return (
    <div className="settings__list" role="radiogroup" aria-label={name}>
      {values.map((value) => (
        <Button
          key={value}
          kind="row"
          role="radio"
          aria-checked={value === chosen}
          className="settings__row"
          onClick={() => onChoose(value)}
        >
          <span className="settings__row-name">{words[value]}</span>
          <span className="settings__row-end" data-tick="true">
            {value === chosen && icon_check_small}
          </span>
        </Button>
      ))}
    </div>
  )
}

type SwitchProps = {
  on: boolean
  label?: string
  className?: string
  onToggle: () => void
  children: ReactNode
}

// On or off: a row whose switch says which, never a tick. Its words are the children.
export function SwitchRow({ on, label, className, onToggle, children }: SwitchProps) {
  return (
    <Button
      kind="row"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={className}
      onClick={onToggle}
    >
      {children}
      <span className="button__switch" aria-hidden="true" />
    </Button>
  )
}

type PageProps = { title: string; back: string; onBack: () => void; children?: ReactNode }

// A page of Settings, or Settings itself: its name, and the way back to where it came from.
export function SettingsFrame({ title, back, onBack, children }: PageProps) {
  return (
    <main className="settings" aria-label={title}>
      <header className="settings__top" data-back={back}>
        <BoardsOpen wide />
        <Button kind="disc" className="settings__back" aria-label={back} onClick={onBack}>
          {icon_back}
        </Button>
        <h1 className="settings__title">{title}</h1>
      </header>
      {children}
    </main>
  )
}

const prompt_idle_ms = 900

type FieldProps = {
  label: string
  placeholder: string
  length_max: number
  kept: string

  // Keeps the words, given those they replace: null once kept, or why they were not.
  save: (text: string, base: string) => Promise<string | null>

  // A name is one line, and shows under it as others will see it.
  one_line?: boolean
  shown?: (text: string) => ReactNode
}

function use_idle_save(text: string, state: Kept, save: () => Promise<void>) {
  useEffect(() => {
    if (state.phase !== 'typed') return

    const timer = window.setTimeout(() => void save(), prompt_idle_ms)
    return () => window.clearTimeout(timer)
  }, [text, state, save])
}

function use_followed_kept(
  kept: string,
  based: { current: string },
  text: string,
  text_set: (value: string) => void,
  state: Kept,
  state_set: (state: Kept) => void,
  words: KeptWords,
) {
  useEffect(() => {
    if (kept === based.current || text !== words.saved || state.phase === 'writing') return
    based.current = kept
    words.latest = kept
    words.saved = kept
    text_set(kept)
    state_set({ phase: 'saved' })
  }, [kept, based, text, text_set, state, state_set, words])
}

// Words the person writes for agents. They are kept a moment after the typing stops, and when
// the field is left; a tick says they are kept, and a refusal says why not.
export function KeptField(props: FieldProps) {
  const { label, placeholder, length_max, kept, save: keep } = props
  const [text, text_set] = useState(kept)
  const [state, state_set] = useState<Kept>({ phase: 'saved' })
  const [words] = useState(() => new KeptWords(kept))
  const keep_ref = useRef(keep)
  keep_ref.current = keep
  const kept_ref = useRef(kept)
  kept_ref.current = kept
  const based = useRef(kept)
  const save = useCallback(
    () =>
      words.save(async (value, base) => {
        const said = await keep_ref.current(value, base)
        if (said === null) based.current = kept_ref.current
        return said
      }, state_set),
    [words],
  )
  const type = (value: string) => {
    words.latest = value
    text_set(value)
    state_set({ phase: 'typed' })
  }
  use_idle_save(text, state, save)
  use_followed_kept(kept, based, text, text_set, state, state_set, words)
  useEffect(
    () => () => {
      void words.save(keep_ref.current, state_set)
    },
    [words],
  )
  return (
    <div className="settings__prompt">
      {props.one_line ? (
        <input
          className="settings__field"
          aria-label={label}
          placeholder={placeholder}
          maxLength={length_max}
          value={text}
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && void save()}
          onBlur={() => void save()}
        />
      ) : (
        <textarea
          className="settings__field"
          aria-label={label}
          placeholder={placeholder}
          maxLength={length_max}
          value={text}
          onChange={(event) => type(event.target.value)}
          onBlur={() => void save()}
        />
      )}
      {props.shown?.(text)}
      <p
        className="settings__kept"
        role="status"
        data-state={state.phase === 'saved' ? 'kept' : 'not'}
      >
        {state.phase === 'saved' && words.saved !== kept && <>{icon_check_small} Saved</>}
        {state.phase === 'refused' && state.message}
      </p>
    </div>
  )
}
