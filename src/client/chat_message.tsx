import { answer_pinned } from '../shared/agent_marks'
import { answer_yes, yes_repeats, type YesAsk } from '../shared/answer_yes'
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { assert, unreachable } from '../shared/assert'
import { comments_parse, type ShapeComment } from '../shared/shape_comments'
import { take_named } from '../shared/take'
import { code_tokens } from './chat_code'
import {
  markup_blocks,
  slip_leaves,
  type Block,
  type Cell,
  type ListItem,
} from './chat_markup'
import { icon_copied, icon_copy, icon_recenter } from './icons'
import { InlineList, keys_kept, LeafView, Places } from './chat_inline'
import { DrawnReplies } from './drawn_reply'
import { motion_ms } from './motion'
import { use_place_press } from './place_context'
import { AnswerFile } from './answer_file'
import { TalkSlip } from './talk_card'
import { text_copy } from './text_copy'
import './chat_message.css'
import { Button } from './button'
import { use_features } from './features_data'

const VisualBlock = lazy(() =>
  import('./visual_block').then((visual) => ({ default: visual.VisualBlock })),
)

export function AnswerText({ text }: { text: string }) {
  const given = useContext(YesRows)
  const yes = useMemo(() => answer_yes(text), [text])
  const pinned = useMemo(() => answer_pinned(text), [text])
  const rows = yes !== null && given?.text === text ? given.rows : null
  const words = pinned?.lead ?? yes?.lead ?? text
  const said = yes === null || rows !== null || yes_repeats(yes, text)
  const read = said ? words : `${words}\n\n${asks_listed(yes.asks)}`
  const blocks = useMemo(() => (read.trim() === '' ? [] : markup_blocks(read)), [read])
  const listed = pinned !== null && pinned.inline !== true
  const drawn = useContext(DrawnReplies)
  return (
    <Places.Provider value={pinned?.comments ?? []}>
      <DrawnReplies.Provider value={drawn?.text === text ? drawn : null}>
        <div className="chat-text">
          {blocks.map((block, index) => (
            <BlockView
              key={index}
              block={block}
              at={blocks.slice(0, index).filter(
                (one) => one.kind === 'code' && one.language === 'visual',
              ).length}
            />
          ))}
          {listed && <SlipComments comments={pinned.comments} />}
          {rows}
        </div>
      </DrawnReplies.Provider>
    </Places.Provider>
  )
}

export type YesRowsGiven = { readonly text: string; readonly rows: ReactNode }
export const YesRows = createContext<YesRowsGiven | null>(null)

const asks_listed = (asks: readonly YesAsk[]) =>
  asks
    .map(({ text, choices }, at) => {
      const between = choices === undefined ? '' : ` ${choices.join(' or ')}?`
      return `${asks.length === 1 ? '' : `${at + 1}. `}${text}${between}`
    })
    .join('\n')

export function SlipText({ text }: { text: string }) {
  const comments = useMemo(() => comments_parse(text), [text])
  const leaves = useMemo(() => slip_leaves(text), [text])

  if (comments !== null) return <SlipComments comments={comments} />

  if (take_named(text) !== null) return <TalkSlip text={text} />

  return (
    <p className="chat__words">
      {leaves.map((leaf, index) => (
        <LeafView key={index} leaf={leaf} />
      ))}
    </p>
  )
}

function SlipComments({ comments }: { comments: readonly ShapeComment[] }) {
  return (
    <ol className="chat__comments">
      {comments.map((comment, index) => (
        <CommentRow key={index} comment={comment} n={index + 1} />
      ))}
    </ol>
  )
}

function CommentRow({ comment, n }: { comment: ShapeComment; n: number }) {
  const { press, lost } = use_place_press(comment)
  const words = (
    <>
      <span className="chat__comment-n" aria-hidden="true">
        {n}
      </span>
      <span>
        {comment.text}
        {comment.ids.length > 1 && <small>, {comment.ids.length} shapes</small>}
        {lost !== null && <small>{lost}</small>}
      </span>
    </>
  )

  if (press === null) return <li>{words}</li>

  return (
    <li data-place="true">
      {comment.board === undefined && <AnswerFile ids={comment.ids} />}
      <button
        type="button"
        className="chat__place"
        aria-label={`Show on the canvas: ${comment.text}`}
        onClick={press}
        onKeyDown={keys_kept}
      >
        {words}
        <span className="chat__place-go" aria-hidden="true">
          {icon_recenter}
        </span>
      </button>
    </li>
  )
}

function BlockView({ block, at }: { block: Block; at: number }) {
  switch (block.kind) {
    case 'paragraph':
      return (
        <p className="chat-text__paragraph" data-lead={block.lead}>
          <InlineList content={block.content} />
        </p>
      )
    case 'heading':
      return (
        <h3 className="chat-text__heading">
          <InlineList content={block.content} />
        </h3>
      )
    case 'quote':
      return (
        <blockquote className="chat-text__quote">
          <InlineList content={block.content} />
        </blockquote>
      )
    case 'list':
      return <ListView ordered={block.ordered} items={block.items} />
    case 'code':
      if (block.language === 'visual') return <Visual text={block.text} at={at} />

      return <CodeBlock language={block.language} text={block.text} />
    case 'table':
      return <TableBlock block={block} />
    case 'rule':
      return <hr className="chat-text__rule" />
    default:
      return unreachable(block)
  }
}

function Visual({ text, at }: { text: string; at: number }) {
  const features = use_features()
  const on = features?.chat_visuals === true
  const builds = features?.chat_builds === true
  const code = <CodeBlock language="json" text={text} />

  if (!on) return code

  return (
    <Suspense fallback={null}>
      <VisualBlock text={text} at={at} builds={builds} broken={code} />
    </Suspense>
  )
}

const short_length_max = 16

function TableBlock({ block }: { block: Extract<Block, { kind: 'table' }> }) {
  const { head, rows, align } = block
  assert(head.length === align.length, 'each column is aligned or not')
  const scroller = use_sideways_scroll<HTMLDivElement>()
  const cell = (Tag: 'th' | 'td', one: Cell, column: number, scope?: 'col' | 'row') => (
    <Tag key={column} scope={scope} style={{ textAlign: align[column] ?? undefined }}>
      <div data-short={one.length <= short_length_max}>
        <InlineList content={one.content} />
      </div>
    </Tag>
  )
  return (
    <div className="chat-table" ref={scroller} onKeyDown={keys_kept}>
      <table>
        <thead>
          <tr>{head.map((one, column) => cell('th', one, column, 'col'))}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((one, column) =>
                column === 0 ? cell('th', one, column, 'row') : cell('td', one, column),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ListView({ ordered, items }: { ordered: boolean; items: readonly ListItem[] }) {
  assert(items.length >= 1, 'a list has an item')
  const marker_length_max = Math.max(...items.map((item) => item.marker.length))
  const gutter_em = marker_length_max <= 2 ? 1.65 : 1.65 + 0.55 * (marker_length_max - 2)
  const style = { '--chat-gutter': `${gutter_em}em` } as CSSProperties
  const Tag = ordered ? 'ol' : 'ul'
  return (
    <Tag className="chat-text__list" style={style}>
      {items.map((item, index) => (
        <li key={index} className="chat-text__item" data-depth={item.depth}>
          <span className="chat-text__marker">{item.marker}</span>
          <span className="chat-text__item-words">
            <InlineList content={item.content} />
          </span>
        </li>
      ))}
    </Tag>
  )
}

function CodeBlock({ language, text }: { language: string | null; text: string }) {
  const tokens = useMemo(() => code_tokens(text, language), [text, language])
  const scroller = use_sideways_scroll<HTMLPreElement>()
  return (
    <div className="chat-code">
      <pre className="chat-code__scroll" ref={scroller} onKeyDown={keys_kept}>
        <code>
          {tokens.map((token, index) =>
            token.kind === 'plain' ? (
              token.text
            ) : (
              <span key={index} className={`chat-code__${token.kind}`}>
                {token.text}
              </span>
            ),
          )}
        </code>
      </pre>
      <CodeCopy text={text} code={scroller} />
    </div>
  )
}

function CodeCopy({ text, code }: { text: string; code: RefObject<HTMLPreElement | null> }) {
  const [phase, change] = useState<'ready' | 'pending' | 'tick' | 'selected'>('ready')
  const copied = phase === 'tick'
  useEffect(() => {
    if (!copied) return

    const timer = window.setTimeout(() => change('ready'), motion_ms('linger'))
    return () => window.clearTimeout(timer)
  }, [copied])
  const press = () => {
    if (!copied) change('pending')
    void text_copy(text).then((done) => {
      if (done) return change('tick')

      const element = code.current

      if (element === null) return change('ready')

      if (!copied) change('selected')
      const range = document.createRange()
      range.selectNodeContents(element)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    })
  }
  return (
    <Button
      kind="icon"
      className="chat-code__copy"
      data-copied={copied}
      aria-label={copied ? 'Copied' : 'Copy code'}
      onClick={press}
      onKeyDown={keys_kept}
    >
      {copied ? icon_copied : icon_copy}
    </Button>
  )
}

function use_sideways_scroll<Scrolled extends HTMLElement>() {
  const scroller = useRef<Scrolled>(null)
  useEffect(() => {
    const element = scroller.current

    if (!element) return

    const update = () => {
      if (element.scrollWidth - element.clientWidth > 1) element.tabIndex = 0
      else element.removeAttribute('tabindex')
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return scroller
}
