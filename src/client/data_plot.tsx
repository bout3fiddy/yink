// A live plot on the canvas: lines, dots, columns or a heat grid from one query's rows, at the
// size of its shape. A mouse reads a mark by resting on it and a finger by a tap.

import './data_plot.css'
import { useMemo, useState, type CSSProperties } from 'react'
import { useEditor } from 'tldraw'
import type { DataWidgetMeta, SqlRow } from '../shared/data_feed'
import { FeedProblem, feed_problem, use_feed_query, type DataFeedStore } from './data_feed'
import { cell_text } from './data_plot_layout'
import { forms_plain, tone_of, type Drawn, type Frame, type Readout } from './data_plot_marks'
import { spans_draw } from './data_plot_spans'
import { keep_click, num, row_act, str, use_board_tap, type BoardTap } from './data_widget_parts'

const legend_max = 5
const forms = { ...forms_plain, spans: spans_draw }
const plot_draw = (frame: Frame): Drawn => forms[frame.meta.form ?? 'line'](frame)
type Look = { readonly name: string; readonly tone: string; readonly hollow: boolean }

// The words for the looks of the marks. Lines are named at their ends and a grid along its
// sides; marks that look alike have no words of their own here.
function looks_of(rows: readonly SqlRow[], form: DataWidgetMeta['form']): Look[] {
  if (form !== 'scatter' && form !== 'columns' && form !== 'spans') return []
  const key = form === 'scatter' ? 'sub' : 'series'
  const looks = new Map<string, Look>()
  for (const row of rows) {
    const name = cell_text(row, key)
    if (name === '' || looks.has(name)) continue
    looks.set(name, { name, tone: tone_of(row), hollow: num(row.hollow) === 1 })
  }
  const found = [...looks.values()]
  const apart = new Set(found.map(({ tone, hollow }) => `${tone} ${hollow}`))
  return found.length > 1 && found.length <= legend_max && apart.size === found.length ? found : []
}

function Caption(props: {
  title: string
  subtitle: string
  h: number
  looks: Look[]
  form: string
}) {
  return (
    <figcaption style={{ height: props.h }}>
      {props.title && <h3>{props.title}</h3>}
      <p>
        <span>{props.subtitle}</span>
        <span className="dp-legend">
          {props.looks.map(({ name, tone, hollow }) => (
            <span key={name}>
              <i data-form={props.form} data-tone={tone} data-hollow={hollow} />
              {name}
            </span>
          ))}
        </span>
      </p>
    </figcaption>
  )
}

function ReadoutCard(props: {
  store: DataFeedStore
  read: Readout
  w: number
  done: () => void
}) {
  const { store, read, w, done } = props
  const click = keep_click(useEditor())
  const { row } = read
  const action = row && str(row.action_label)
  const top = Math.max(0, read.y - 24)
  const style: CSSProperties =
    read.x > w * 0.6 ? { right: w - read.x + 14, top } : { left: read.x + 14, top }
  return (
    <div className="dp-read" style={style}>
      <strong>{read.head}</strong>
      {read.lines.map((line) => (
        <span key={line.key}>
          {line.tone && <i data-tone={line.tone} />}
          {line.value && <b>{line.value}</b>} {line.key}
        </span>
      ))}
      {row && action && (
        <button
          type="button"
          className="dw-action"
          {...click}
          onClick={() => {
            row_act(store, row)
            done()
          }}
        >
          {action}
        </button>
      )}
    </div>
  )
}

// The same numbers in words, for a reader that does not see the marks.
function Spoken(props: { rows: readonly SqlRow[]; drawn: Drawn; name: string }) {
  return (
    <ul className="visually-hidden" aria-label={props.name}>
      {props.rows.map((_, index) => {
        const read = props.drawn.read(index)
        if (read === null) return null
        const values = read.lines.map((line) => `${line.value} ${line.key}`.trim())
        return <li key={index}>{`${read.head}: ${values.join(', ')}`}</li>
      })}
    </ul>
  )
}

function local(node: HTMLElement, at: BoardTap, w: number, h: number): BoardTap {
  const seen = node.getBoundingClientRect()
  if (seen.width === 0 || seen.height === 0) return { x: 0, y: 0 }
  return {
    x: ((at.x - seen.left) / seen.width) * w,
    y: ((at.y - seen.top) / seen.height) * h,
  }
}

const no_rows: readonly SqlRow[] = []

function Plot(props: {
  store: DataFeedStore
  meta: DataWidgetMeta
  rows: readonly SqlRow[]
  w: number
  h: number
  problem: string
}) {
  const { store, meta, rows, w, h, problem } = props
  const [place, set_place] = useState<BoardTap | null>(null)
  const still = useMemo(() => plot_draw({ meta, rows, w, h, active: null }), [meta, rows, w, h])
  const active = place && still.at(place.x, place.y)
  const drawn = active ? plot_draw({ meta, rows, w, h, active }) : still
  const ref = use_board_tap<HTMLDivElement>((tap) => {
    const at = local(ref.current!, tap, w, h)
    const found = still.at(at.x, at.y)
    // A mark that only leads elsewhere goes there at once. One with an action word says it first.
    if (found?.row && !str(found.row.action_label)) row_act(store, found.row)
    else set_place(found ? at : null)
  })
  return (
    <div
      ref={ref}
      className="dp-plot"
      style={{ height: h }}
      onPointerMove={(event) => {
        if (event.pointerType !== 'mouse' || event.buttons !== 0) return
        // Resting on the card itself keeps the mark it speaks of.
        if (event.target instanceof Element && event.target.closest('.dp-read')) return
        set_place(local(event.currentTarget, { x: event.clientX, y: event.clientY }, w, h))
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') set_place(null)
      }}
    >
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
        {rows.length > 0 && drawn.marks}
      </svg>
      {problem && <p className="dp-empty">{problem}</p>}
      {active && <ReadoutCard store={store} read={active} w={w} done={() => set_place(null)} />}
      <Spoken rows={rows} drawn={still} name={meta.title ?? meta.y_label ?? 'Plot'} />
    </div>
  )
}

export function PlotWidget(props: {
  store: DataFeedStore
  meta: DataWidgetMeta
  w: number
  h: number
}) {
  const { store, meta, w } = props
  const result = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const words = use_feed_query(store, meta.feed, meta.title_sql, meta.params)
  const said = words?.ok ? words.rows[0] : undefined
  const title = str(said?.title) || (meta.title ?? '')
  const subtitle = str(said?.subtitle) || (meta.subtitle ?? '')
  const rows = result?.ok ? result.rows : no_rows
  const looks = looks_of(rows, meta.form)
  const sub_h = subtitle || looks.length > 0 ? 22 : 0
  const head_h = title || sub_h > 0 ? (title ? 28 : 0) + sub_h + 14 : 0
  const failure = feed_problem(result)
  const words_failure = feed_problem(words)
  const problem = failure
    ? failure
    : !result
      ? ''
      : rows.length === 0
        ? 'Nothing here in this time yet.'
        : ''
  const words_h = words_failure ? 22 : 0
  return (
    <figure className="dp">
      {head_h > 0 && (
        <Caption
          title={title}
          subtitle={subtitle}
          h={head_h}
          looks={looks}
          form={meta.form ?? 'line'}
        />
      )}
      {words_failure && <FeedProblem result={words} />}
      <Plot
        store={store}
        meta={meta}
        rows={rows}
        w={w}
        h={Math.max(60, props.h - head_h - words_h)}
        problem={problem}
      />
    </figure>
  )
}
