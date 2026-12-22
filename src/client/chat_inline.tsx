// The words inside a line of a message: its strong words, code, files, links and places. Apart
// from the rest of a message, which can hold a drawing's files and takes: Home shows an agent's
// step by these, and must not wait for the canvas to load (src/client/home_first.test.ts).

import { Fragment, createContext, useContext, useMemo, useState, type KeyboardEvent } from 'react'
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
import { PlaceGo } from './place_context'
import { place_state, use_walk, walk_to } from './place_walk'
import './chat_message.css'

// Keys pressed in a message's links and code stay in the chat: arrows scroll code, not the
// canvas. Escape still reaches the drawer, which closes.
export function keys_kept(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape') event.stopPropagation()
}

// The places an answer links on its words, numbered as their pins on the canvas are.
export const Places = createContext<readonly ShapeComment[]>([])

// Words an agent linked to shapes: pressed, the view goes to them, and the walk round the
// answer's places begins there. Its number is its pin's. Where there is no canvas, or the
// answer does not number it, it is the words alone.
function PlaceWords({ text, place }: { text: string; place: ShapeComment }) {
  const go = useContext(PlaceGo)
  const places = useContext(Places)
  const current = use_walk()
  const [gone, gone_set] = useState(false)
  const key = place_key(place)
  const at = places.findIndex((each) => place_key(each) === key)

  if (go === null || at < 0) return <>{text}</>

  const press = () => {
    const there = go({ ids: place.ids, line: place.line })
    gone_set(!there)

    if (there) walk_to(places, at)
  }
  return (
    <>
      <Button
        kind="word"
        className="chat-text__place"
        data-place={gone ? 'gone' : place_state(current, places, key)}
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
      {gone && <small className="chat-text__place-gone">, not on the board now</small>}
    </>
  )
}

// A step an agent took, as an answer's words are shown: its command in code, its files and
// folders as names, its strong words strong.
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

// A link that is its own address shows its place on one line, the middle giving way on a
// narrow thread, and is named by the whole address. A link with its own words shows those.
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

// A link to this board's own address opens in place. From an icon on the home screen a new
// window opens in the browser, which keeps none of what the icon keeps, its pairing above all:
// a pairing link tapped in the icon's chat pairs the icon.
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

