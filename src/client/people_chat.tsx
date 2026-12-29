import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import { Button } from './button'
import { icon_lock, icon_send } from './icons'
import { plain_text_line_break, use_plain_text } from './plain_text'

export type PeopleLine = {
  readonly key: string
  readonly mine: boolean
  readonly name: string
  readonly guest: boolean
  readonly text: string
  readonly at_ms: number

  readonly label?: string
  readonly receipt?: string
  readonly undo?: { readonly word: string; readonly run: () => void }
}

export function PeopleThread({ lines, rules }: { lines: readonly PeopleLine[]; rules: string }) {
  const log = useRef<HTMLOListElement>(null)
  useLayoutEffect(() => {
    const scroller = log.current?.closest<HTMLElement>('.chat__scroll')
    scroller?.scrollTo({ top: scroller.scrollHeight })
  }, [lines.length])
  return (
    <div className="chat__lane mp-people">
      <p className="mp-rules">
        {icon_lock}
        <span>{rules}</span>
      </p>
      {lines.length === 0 && <p className="mp-quiet">Nothing said yet.</p>}
      <ol ref={log} className="chat__log" role="log" aria-label="People messages">
        {lines.map((line) =>
          line.mine ? <Mine key={line.key} line={line} /> : <Said key={line.key} line={line} />,
        )}
      </ol>
    </div>
  )
}

function Mine({ line }: { line: PeopleLine }) {
  return (
    <li className="chat__mine">
      <div className="chat__slip">
        {line.label && <span className="chat__sketch mp-slip-label">{line.label}</span>}
        <p className="chat__words">{line.text}</p>
      </div>
      {(line.receipt || line.undo) && (
        <div className="chat__receipt">
          {line.receipt && <span>{line.receipt}</span>}
          {line.undo && (
            <Button kind="quiet" onClick={line.undo.run}>
              {line.undo.word}
            </Button>
          )}
        </div>
      )}
    </li>
  )
}

function Said({ line }: { line: PeopleLine }) {
  return (
    <li className="mp-said" data-guest={line.guest}>
      <span className="mp-said__who">{line.name}</span>
      <div className="mp-said__slip">
        <p className="chat__words">{line.text}</p>
      </div>
    </li>
  )
}

type ComposerProps = {
  hint: string
  label: string
  send: (text: string) => Promise<string | null>

  under?: ReactNode
}

type PeopleSend =
  | { phase: 'ready'; refusal: null }
  | { phase: 'posting'; refusal: string | null }
  | { phase: 'preserved'; refusal: string }

export function PeopleComposer({ hint, label, send, under }: ComposerProps) {
  const [text, text_set] = useState('')
  const [post, post_set] = useState<PeopleSend>({ phase: 'ready', refusal: null })
  const busy = post.phase === 'posting'
  const { refusal } = post
  const box = use_plain_text(text, text_set, busy)
  const ready = text.trim() !== '' && !busy
  const go = async () => {
    if (!ready) return

    post_set({ phase: 'posting', refusal })
    const refused = await send(text.trim())
    if (refused !== null) return post_set({ phase: 'preserved', refusal: refused })

    post_set({ phase: 'ready', refusal: null })
    text_set('')
  }
  assert(hint.length > 0 && label.length > 0, 'the well says what it is for')
  return (
    <div className="chat__foot">
      <div className="chat__lane">
        <div className="chat__composer" data-ready={ready}>
          <div className="chat__plate">
            <div className="chat__field-box mp-field-box">
              {text === '' && (
                <span className="chat__hint" aria-hidden="true">
                  {hint}
                </span>
              )}
              <div
                {...box}
                className="chat__field"
                role="textbox"
                aria-multiline="true"
                aria-label={label}
                aria-placeholder={hint}
                aria-readonly={busy}
                contentEditable="plaintext-only"
                onKeyDown={(event) => enter_sends(event, busy, () => void go())}
              />
            </div>
            <Button
              kind="send"
              className="chat__send"
              aria-label="Send"
              disabled={!ready}
              onClick={() => void go()}
            >
              {icon_send}
            </Button>
          </div>
        </div>
        {refusal && (
          <p className="chat__caption" role="status">
            {refusal}
          </p>
        )}
        {under && <div className="mp-under">{under}</div>}
      </div>
    </div>
  )
}

function enter_sends(event: KeyboardEvent<HTMLDivElement>, busy: boolean, go: () => void) {
  event.stopPropagation()

  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return

  if (plain_text_line_break(event, busy)) return

  if (event.key !== 'Enter' || event.shiftKey || event.altKey) return

  event.preventDefault()
  go()
}

export function names_said(names: readonly string[]): string {
  assert(names.length > 0, 'someone is named')
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
