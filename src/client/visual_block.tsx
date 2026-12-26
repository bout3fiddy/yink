// A visual in an answer, composed by an agent from Yink's own parts and drawn by json-render.
// It comes in its own file, fetched by the first answer that holds one. A choice changes what is
// shown on this screen alone: no part can send, open or approve anything.

import './visual.css'
import { useMemo, type ReactNode } from 'react'
import {
  JSONUIProvider,
  Renderer,
  useBoundProp,
  type ComponentRegistry,
  type ComponentRenderProps,
} from '@json-render/react'
import { InlineList } from './chat_inline'
import { inline_parse } from './chat_markup'
import { Button } from './button'
import { ChartPart } from './visual_chart'
import { DrawingPart } from './visual_drawing'
import { parts, visual_read, type PartName, type PartProps } from './visual_catalog'

const said = (text: string) => <InlineList content={inline_parse(text)} />

type Bound = { readonly bindings?: Record<string, string>; readonly children?: ReactNode }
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
  const [value, change] = useBoundProp(props.value, props.path)
  return (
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
      <DrawingPart {...props} />
    </Headed>
  ),
  Choice: (props, { bindings }) => <Choice {...props} path={bindings?.value} />,
}

// A part whose words a choice has just changed is read again: one that no longer fits is left out.
function part<Name extends PartName>(name: Name) {
  return function Part({ element, bindings, children }: ComponentRenderProps) {
    const read = parts[name].safeParse(element.props)
    if (!read.success) return null
    return <>{draws[name](read.data as PartProps<Name>, { bindings, children })}</>
  }
}

const registry = Object.fromEntries(
  (Object.keys(parts) as PartName[]).map((name) => [name, part(name)]),
) as ComponentRegistry

export default function VisualBlock({ text, broken }: { text: string; broken: ReactNode }) {
  const read = useMemo(() => visual_read(text), [text])
  if (!read.ok) return <>{broken}</>
  return (
    <div className="visual">
      <JSONUIProvider registry={registry} initialState={read.spec.state ?? {}}>
        <Renderer spec={read.spec} registry={registry} />
      </JSONUIProvider>
    </div>
  )
}
