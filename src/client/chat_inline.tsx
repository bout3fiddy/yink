import { Fragment, createContext, useContext, useMemo, type KeyboardEvent } from 'react'
import { unreachable } from '../shared/assert'
import { place_key, type ShapeComment } from '../shared/shape_comments'
import { Button } from './button'
import {
  address_shown,
  inline_parse,
  reference_pieces,
  type Inline,
  type Leaf,
} from './chat_markup'
import { use_place_press } from './place_context'
import { place_state, use_walk, walk_to } from './place_walk'
import './chat_message.css'

export function keys_kept(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape') event.stopPropagation()
}

export const Places = createContext<readonly ShapeComment[]>([])

function PlaceWords({ text, place }: { text: string; place: ShapeComment }) {
  const { press: go, lost } = use_place_press(place)
  const places = useContext(Places)
  const current = use_walk()
  const key = place_key(place)
  const at = places.findIndex((each) => place_key(each) === key)

  if (go === null || at < 0) return <>{text}</>

  const press = () => {
    if (go()) walk_to(places, at)
  }
  return (
    <>
      <Button
        kind="word"
        className="chat-text__place"
        data-place={lost !== null ? 'gone' : place_state(current, places, key)}
        data-place-key={key}
        aria-label={`Show on the canvas: ${text}`}
        onClick={press}
        onKeyDown={keys_kept}
      >
        <span className="chat-text__place-hop">
          {text}
          <span className="chat-text__place-n" aria-hidden="true">
            {at + 1}
          </span>
        </span>
      </Button>
      {lost !== null && <small className="chat-text__place-gone">{lost}</small>}
    </>
  )
}

export function StepWords({ text }: { text: string }) {
  const content = useMemo(() => inline_parse(text), [text])
  return <InlineList content={content} />
}

export function InlineList({ content }: { content: readonly Inline[] }) {
  return (
    <>
      {content.map((inline, index) => (
        <InlineView key={index} inline={inline} />
      ))}
    </>
  )
}

function InlineView({ inline }: { inline: Inline }) {
  if (inline.kind === 'strong' || inline.kind === 'emphasis') {
    const Tag = inline.kind === 'strong' ? 'strong' : 'em'
    return (
      <Tag>
        <InlineList content={inline.children} />
      </Tag>
    )
  }

  return <LeafView leaf={inline} />
}

export function LeafView({ leaf }: { leaf: Leaf }) {
  switch (leaf.kind) {
    case 'text':
      return <>{leaf.text}</>
    case 'reference':
    case 'code':
      return (
        <code className={`chat-text__${leaf.kind}`}>
          <Breakable text={leaf.text} />
        </code>
      )
    case 'link':
      return <LinkView text={leaf.text} href={leaf.href} children={leaf.children} />
    case 'place':
      return <PlaceWords text={leaf.text} place={leaf.place} />
    default:
      return unreachable(leaf)
  }
}

function LinkView({
  text,
  href,
  children,
}: {
  text: string
  href: string
  children?: readonly Inline[]
}) {
  const shown = children === undefined ? address_shown({ text, href }) : null
  return (
    <a
      className="chat-text__link"
      href={href}
      title={href}
      {...(link_own(href) ? {} : { target: '_blank' })}
      rel="noopener noreferrer nofollow"
      referrerPolicy="no-referrer"
      onKeyDown={keys_kept}
      {...(shown === null ? {} : { 'aria-label': href, 'data-address': true })}
    >
      {shown === null ? (
        children === undefined ? (
          text
        ) : (
          <InlineList content={children} />
        )
      ) : (
        <>
          <span className="chat-text__link-start">{shown.start}</span>
          {shown.end !== '' && <span className="chat-text__link-end">{shown.end}</span>}
        </>
      )}
    </a>
  )
}

export function link_own(href: string): boolean {
  if (typeof location === 'undefined') return false

  try {
    return new URL(href).origin === location.origin
  } catch {
    return false
  }
}

function Breakable({ text }: { text: string }) {
  const pieces = reference_pieces(text)
  return (
    <>
      {pieces.map((piece, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {piece}
        </Fragment>
      ))}
    </>
  )
}

