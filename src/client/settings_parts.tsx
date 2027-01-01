import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { icon_back, icon_check_small, icon_row_opens } from './icons'
import { BoardsOpen } from './boards_open'
import { Button } from './button'
import { KeptWords, type Kept } from './kept_words'

export function Section({ name, children }: { name: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="settings__part" aria-labelledby={id}>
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
const close_save_tries_max = 3

type FieldProps = {
  label: string
  placeholder: string
  length_max: number
  kept: string

  save: (text: string, base: string) => Promise<string | null>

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
  written: { current: string | null },
) {
  useEffect(() => {
    if (kept === based.current || text !== words.saved || words.busy) return
    based.current = kept
    if (kept !== written.current) written.current = null
    words.latest = kept
    words.saved = kept
    text_set(kept)
    state_set({ phase: 'saved' })
  }, [kept, based, text, text_set, state, state_set, words, written])
}

async function close_save(
  words: KeptWords,
  keep: (text: string, base: string) => Promise<string | null>,
  show: (state: Kept) => void,
): Promise<void> {
  for (let tries = 0; tries < close_save_tries_max; tries += 1) {
    if (words.latest === words.saved) return
    try {
      await words.save(keep, show)
    } catch {
      return
    }
  }
}

function KeptLine({ state, saved }: { state: Kept; saved: boolean }) {
  const kept = state.phase === 'saved'
  return (
    <p className="settings__kept" role="status" data-state={kept ? 'kept' : 'not'}>
      {kept && saved && <>{icon_check_small} Saved</>}
      {state.phase === 'refused' && state.message}
    </p>
  )
}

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
  const written = useRef<string | null>(null)
  const save = useCallback(
    () =>
      words.save(async (value, base) => {
        const said = await keep_ref.current(value, base)
        if (said === null) {
          based.current = kept_ref.current
          written.current = value
        }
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
  use_followed_kept(kept, based, text, text_set, state, state_set, words, written)
  useEffect(
    () => () => {
      void close_save(words, keep_ref.current, state_set)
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
      <KeptLine state={state} saved={words.saved === written.current} />
    </div>
  )
}
