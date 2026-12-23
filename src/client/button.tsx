// The one button. Its kind says what it is, and buttons.css alone says how each kind looks:
//
//   main      the one to take on a sheet: a green word, underlined
//   firm      the one deed a screen waits on, such as letting a guest in: a word on green,
//             its corners turned a little
//   action    anything else to do: a green word
//   quiet     leave, go elsewhere, fold: a grey word
//   danger    what cannot be undone: a rose word
//   pill      a word that never changes, on green; pill-quiet, on the blotter
//   yes       44 round, a green thumb; pressed, full on pale moss: yes to what an agent asks
//   no        the same turned down, grey; pressed, full in ink on the blotter
//   icon      44 round; disc, on a 40 stone; close, a grey cross; send, the green disc
//   stop      the white stone that ends what an agent does; stop-edged, its mark on a line
//   play-edged  Play on a line, where stop-edged will stand: edged and drawn in green
//   row       a line of a list or a menu, 48 tall
//   word      green words inside a sentence, in the sentence's own type, that are pressed: text to
//             look at and to wrap, a button to press
//   day       a day of the week to paint, a share of its line; date, a day of a month, a disc
//
// A name or a count is a word, never a pill: it grows. buttons.test.ts holds every button to it.

import {
  forwardRef,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
} from 'react'
import { icon_close_small } from './icons'

export type ButtonKind =
  | 'main'
  | 'firm'
  | 'action'
  | 'quiet'
  | 'danger'
  | 'pill'
  | 'pill-quiet'
  | 'yes'
  | 'no'
  | 'icon'
  | 'disc'
  | 'close'
  | 'send'
  | 'stop'
  | 'stop-edged'
  | 'play-edged'
  | 'row'
  | 'word'
  | 'day'
  | 'date'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind: ButtonKind }

function classes(extra: string | undefined): string {
  return extra ? `button ${extra}` : 'button'
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { kind, className, type = 'button', children, ...rest },
  ref,
) {
  if (kind === 'word') {
    return (
      <Word ref={ref} className={classes(className)} {...rest}>
        {children}
      </Word>
    )
  }

  return (
    <button ref={ref} type={type} className={classes(className)} data-kind={kind} {...rest}>
      {kind === 'close' && children === undefined ? icon_close_small : children}
    </button>
  )
})

// A <button> is one solid box however it is styled: in a sentence it cannot wrap, and drops to a
// line of its own at a finger's height. So a word is a span that presses as a button does, by
// Enter as the key goes down and by Space as it comes up.
const Word = forwardRef<HTMLSpanElement, ButtonHTMLAttributes<HTMLElement>>(function Word(
  { onKeyDown, onKeyUp, type: _type, ...rest },
  ref,
) {
  const down = (event: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event)

    if (event.key !== 'Enter' && event.key !== ' ') return

    event.preventDefault()

    if (event.key === 'Enter' && !event.repeat) event.currentTarget.click()
  }
  const up = (event: KeyboardEvent<HTMLElement>) => {
    onKeyUp?.(event)

    if (event.key === ' ') event.currentTarget.click()
  }
  return (
    <span
      ref={ref}
      role="button"
      tabIndex={0}
      data-kind="word"
      {...rest}
      onKeyDown={down}
      onKeyUp={up}
    />
  )
})

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { kind: ButtonKind }

// A button that goes somewhere: a link, in a button's kind.
export const ButtonLink = forwardRef<HTMLAnchorElement, LinkProps>(function ButtonLink(
  { kind, className, ...rest },
  ref,
) {
  return <a ref={ref} className={classes(className)} data-kind={kind} {...rest} />
})
