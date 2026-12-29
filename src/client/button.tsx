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

export const ButtonLink = forwardRef<HTMLAnchorElement, LinkProps>(function ButtonLink(
  { kind, className, ...rest },
  ref,
) {
  return <a ref={ref} className={classes(className)} data-kind={kind} {...rest} />
})
