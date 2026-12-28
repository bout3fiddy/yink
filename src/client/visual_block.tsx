// A visual in an answer, composed by an agent from Yink's own parts and drawn by json-render.
// It comes in its own file, fetched by the first answer that holds one. What is set in it changes
// this screen alone, and is kept on this device; only an Ask or a Send tells the agent anything,
// as the person's own message, when they press it (visual_build.tsx, drawn_reply.ts).

import './visual.css'
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import {
  JSONUIProvider,
  Renderer,
  useBoundProp,
  useStateStore,
  type ComponentRegistry,
  type ComponentRenderProps,
} from '@json-render/react'
import { InlineList, keys_kept } from './chat_inline'
import { inline_parse } from './chat_markup'
import { Button } from './button'
import { ChartPart } from './visual_chart'
import { DrawingPart } from './visual_drawing'
import {
  AskPart, BoxPart, ButtonPart, CheckPart, FieldPart, GridPart, OptionPart, PicturePart, PlaceOf,
  SendPart, SliderPart,
} from './visual_build'
import {
  parts, props_kept, visual_read, type PartName, type PartProps, type VisualDrawn,
} from './visual_catalog'
import { drawn_keep, drawn_kept, DrawnReplies } from './drawn_reply'
import { visual_icon } from './visual_icon'
import { StartPart } from './visual_start'
import { props_filled } from './visual_live'

const said = (text: string) => <InlineList content={inline_parse(text)} />

type Bound = {
  readonly bindings?: Record<string, string>
  readonly children?: ReactNode

  // Whether this part is the one that shows its question.
  readonly head: boolean
  readonly drawn: VisualDrawn

  // The part's own name in the visual.
  readonly part: string
}
type Draw<Name extends PartName> = (props: PartProps<Name>, bound: Bound) => ReactNode

function Headed(props: { title?: string; note?: string; children: ReactNode }) {
  if (props.title === undefined && props.note === undefined) return <>{props.children}</>
  return (
    <figure className="visual-headed">
      <figcaption>
        {props.title && <h4>{props.title}</h4>}
        {props.note && <p>{said(props.note)}</p>}
      </figcaption>
      {props.children}
    </figure>
  )
}

function Choice(props: PartProps<'Choice'> & { path: string | undefined }) {
  const [bound, change_bound] = useBoundProp(props.value, props.path)
  const { get, set } = useStateStore()
  const { bind } = props
  const value = bind === undefined ? bound : get(bind)
  const change = (option: string) => (bind === undefined ? change_bound(option) : set(bind, option))
  const choice = (
    <div className="visual-choice" role="radiogroup" aria-label={props.label}>
      {props.options.map((option) => (
        <Button
          key={option}
          kind="quiet"
          role="radio"
          aria-checked={option === value}
          onClick={() => change(option)}
        >
          {option}
        </Button>
      ))}
    </div>
  )
  // One that answers says what it is of, as every other control does.
  if (bind === undefined) return choice
  return (
    <div>
      <p className="visual-choice__label" aria-hidden="true">
        {props.label}
      </p>
      {choice}
    </div>
  )
}

const draws: { [Name in PartName]: Draw<Name> } = {
  Column: (props, { children }) => (
    <Headed {...props}>
      <div className="visual-column">{children}</div>
    </Headed>
  ),
  Row: (props, { children }) => (
    <Headed {...props}>
      <div className="visual-row">{children}</div>
    </Headed>
  ),
  Words: ({ text, quiet }) => (
    <p className="visual-words" data-quiet={quiet === true}>
      {said(text)}
    </p>
  ),
  Number: ({ value, label, note, tone }) => (
    <div className="visual-number" data-tone={tone ?? 'ink'}>
      <span>{label}</span>
      <strong>{typeof value === 'number' ? value.toLocaleString('en-US') : value}</strong>
      {note && <small>{note}</small>}
    </div>
  ),
  Meter: ({ label, value, max = 100, said: told, tone }) => (
    <div className="visual-meter" data-tone={tone ?? 'green'}>
      <span>{label}</span>
      <b>{told ?? `${Math.round((value / max) * 100)}%`}</b>
      <i
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
      >
        <i style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
      </i>
    </div>
  ),
  Steps: ({ items }) => (
    <ol className="visual-steps">
      {items.map(({ label, note, state = 'next' }, index) => (
        <li key={index} data-state={state}>
          <strong>{label}</strong>
          <span className="visually-hidden">{state}</span>
          {note && <p>{said(note)}</p>}
        </li>
      ))}
    </ol>
  ),
  Table: ({ head, rows }) => (
    <div className="chat-table">
      <table>
        <thead>
          <tr>
            {head.map((one, column) => (
              <th key={column} scope="col">
                {one}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((one, column) => (
                <td key={column}>
                  {typeof one === 'number' ? one.toLocaleString('en-US') : said(one)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
  Chart: (props) => (
    <Headed title={props.title} note={props.note}>
      <ChartPart {...props} />
    </Headed>
  ),
  Drawing: (props) => (
    <Headed title={props.title} note={props.note}>
      <PlaceOf alt={props.alt} of={props.of}>
        <DrawingPart {...props} />
      </PlaceOf>
    </Headed>
  ),
  Choice: (props, { bindings }) => <Choice {...props} path={bindings?.value} />,
  Box: (props, { children }) => (
    <Headed {...props}>
      <BoxPart {...props}>{children}</BoxPart>
    </Headed>
  ),
  Grid: (props, { children }) => (
    <Headed {...props}>
      <GridPart {...props}>{children}</GridPart>
    </Headed>
  ),
  Text: ({ text, role = 'body', tone, align }) => (
    <p className="visual-text" data-role={role} data-tone={tone} data-align={align}>
      {role === 'code' ? text : said(text)}
    </p>
  ),
  Icon: ({ name, tone }) => (
    <span className="visual-icon" data-tone={tone ?? 'ink'} aria-hidden="true">
      {visual_icon(name)}
    </span>
  ),
  Rule: () => <hr className="visual-rule" />,
  Picture: (props) => <PicturePart {...props} />,
  Option: (props, { children }) => <OptionPart {...props}>{children}</OptionPart>,
  Check: (props) => <CheckPart {...props} />,
  Field: (props) => <FieldPart {...props} />,
  Slider: (props) => <SliderPart {...props} />,
  Button: (props) => <ButtonPart {...props} />,
  Ask: (props, { head }) => <AskPart {...props} head={head} />,
  Send: (props, { head, drawn }) => (
    <SendPart {...props} head={head} optional={drawn.optional} labels={drawn.labels} />
  ),
  Start: (props, { part }) => <StartPart {...props} part={part} />,
}

const Drawn = createContext<VisualDrawn | null>(null)

// A part whose words a choice has just changed is read again: one that no longer fits is left out.
function part<Name extends PartName>(name: Name) {
  return function Part({ element, bindings, children }: ComponentRenderProps) {
    const drawn = useContext(Drawn)
    const { state } = useStateStore()
    const read = parts[name].safeParse(props_filled(element.props, state, props_kept))
    if (!read.success || drawn === null) return null
    const part = String((element.props as { part?: unknown }).part)
    const bound = { bindings, children, head: drawn.heads.has(part), drawn, part }
    return <>{draws[name](read.data as PartProps<Name>, bound)}</>
  }
}

const registry = Object.fromEntries(
  (Object.keys(parts) as PartName[]).map((name) => [name, part(name)]),
) as ComponentRegistry

// What the person sets is kept on this device as they set it.
function Keeps({ session, name }: { session: string; name: string }) {
  const { state } = useStateStore()
  useEffect(() => drawn_keep(session, name, state), [session, name, state])
  return null
}

type BlockProps = { text: string; builds: boolean; broken: ReactNode }

export function VisualBlock({ text, builds, broken }: BlockProps) {
  const reply = useContext(DrawnReplies)
  const writing = reply?.at === 'writing'
  const read = useMemo(() => visual_read(text, { builds, writing }), [text, builds, writing])
  const session = builds && !writing ? (reply?.session ?? null) : null
  // An answer may hold several: each keeps its own, by where it begins in the answer.
  const name = reply === null ? '' : `${reply.key} ${reply.text.indexOf(text)}`
  const kept = useMemo(
    () => (session === null ? null : drawn_kept(session, name)),
    [session, name],
  )
  const given = read.ok ? read.spec.state : undefined
  const begun = useMemo(() => ({ ...given, ...kept }), [given, kept])
  if (!read.ok) return writing ? null : <>{broken}</>

  return (
    <div className="visual" onKeyDown={keys_kept}>
      <Drawn.Provider value={read}>
        <JSONUIProvider
          key={`${session === null ? 'read' : 'kept'} ${JSON.stringify(given)}`}
          registry={registry}
          initialState={begun}
        >
          <Renderer spec={read.spec} registry={registry} />
          {session !== null && <Keeps session={session} name={name} />}
        </JSONUIProvider>
      </Drawn.Provider>
    </div>
  )
}
