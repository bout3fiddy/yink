// Widgets for work that is going on now: a track of steps with a clock on the one being done,
// and the lines of code it is about.

import './data_live.css'
import { useEffect, useMemo, useState } from 'react'
import { useEditor } from 'tldraw'
import type { DataWidgetMeta, SqlRow } from '../shared/data_feed'
import { FeedProblem, use_feed_query, type DataFeedStore } from './data_feed'
import { clock_text, code_pieces, dedented } from './data_live_text'
import { keep_click, num, row_act, row_acts, str } from './data_widget_parts'

// The seconds since a step began, by this device's clock.
export function Clock({ since_ms }: { since_ms: number }) {
  const [now, set_now] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => set_now(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="dv-clock">{clock_text(now - since_ms)}</span>
}

const states = new Set(['done', 'now', 'fail', 'wait'])
const state_of = (row: SqlRow) => (states.has(str(row.state)) ? str(row.state) : 'wait')
const state_words: Readonly<Record<string, string>> = {
  done: 'done',
  now: 'being done now',
  fail: 'failed',
  wait: 'not yet',
}

function Knob({ state }: { state: string }) {
  return (
    <svg className="dv-knob" viewBox="-20 -20 40 40" data-state={state} aria-hidden="true">
      {state === 'now' && <circle className="dv-ring" r="15" />}
      <circle className="dv-disc" r="13" />
      {state === 'done' && <path d="M-6 0L-1.500 5L7 -5" />}
      {state === 'fail' && <path d="M-5 -5L5 5M5 -5L-5 5" />}
    </svg>
  )
}

function Stop({ row }: { row: SqlRow }) {
  const state = state_of(row)
  const since = num(row.since_ms)
  return (
    <li className="dv-stop" data-state={state}>
      <Knob state={state} />
      <strong>{str(row.label)}</strong>
      <span className="dv-note">
        {state === 'now' && since > 0 ? <Clock since_ms={since} /> : str(row.note)}
        {state === 'now' && str(row.note) && ` ${str(row.note)}`}
      </span>
      <span className="visually-hidden">{state_words[state]}</span>
    </li>
  )
}

// Several tracks at once: each a line of small knobs, with the words for the step being done.
function Lane({ store, rows }: { store: DataFeedStore; rows: readonly SqlRow[] }) {
  const click = keep_click(useEditor())
  const first = rows[0]!
  const now = rows.find((row) => state_of(row) === 'now')
  const said = now ?? [...rows].reverse().find((row) => state_of(row) !== 'wait') ?? first
  return (
    <button
      type="button"
      className="dw-row dv-lane"
      data-selected={num(first.selected) === 1}
      disabled={!row_acts(first)}
      {...click}
      onClick={() => row_act(store, first)}
    >
      <span className="dw-row__label">
        {str(first.lane_label)}
        {str(first.lane_sub) && <span className="dw-row__sub">{str(first.lane_sub)}</span>}
      </span>
      <span className="dv-knobs">
        {rows.map((row, index) => (
          <Knob key={index} state={state_of(row)} />
        ))}
      </span>
      <span className="dw-row__meta">
        {str(said.label)} {now && num(now.since_ms) > 0 && <Clock since_ms={num(now.since_ms)} />}
      </span>
    </button>
  )
}

export function TrackWidget({ store, meta }: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const result = use_feed_query(store, meta.feed, meta.sql, meta.params)
  if (result && !result.ok) return <FeedProblem result={result} />
  const rows = result?.ok ? result.rows : []
  const lanes = new Map<string, SqlRow[]>()
  for (const row of rows) {
    const lane = str(row.lane)
    lanes.set(lane, [...(lanes.get(lane) ?? []), row])
  }
  if (rows.length === 0) return null
  if (lanes.has('')) {
    return (
      <ol className="dv-track">
        {rows.map((row, index) => (
          <Stop key={index} row={row} />
        ))}
      </ol>
    )
  }
  return (
    <div className="dv-lanes">
      {[...lanes].map(([lane, steps]) => (
        <Lane key={lane} store={store} rows={steps} />
      ))}
    </div>
  )
}

function CodeLine({ row, text }: { row: SqlRow; text: string }) {
  const tone = str(row.tone)
  if (tone === 'file') return <p className="dv-file">{text.trim()}</p>
  if (tone === 'gap') return <p className="dv-gap" aria-hidden="true" />
  return (
    <p className="dv-line" data-tone={tone}>
      <span className="dv-n">{tone === 'cut' ? '−' : tone === 'add' ? '+' : str(row.n)}</span>
      <code>
        {code_pieces(text).map((piece, index) =>
          piece.kind ? (
            <i key={index} data-kind={piece.kind}>
              {piece.text}
            </i>
          ) : (
            piece.text
          ),
        )}
      </code>
    </p>
  )
}

export function CodeWidget({ store, meta }: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const result = use_feed_query(store, meta.feed, meta.sql, meta.params)
  const rows = result?.ok ? result.rows : []
  const texts = useMemo(
    () =>
      dedented(
        rows.map((row) => ({
          text: str(row.text),
          head: ['file', 'gap'].includes(str(row.tone)),
        })),
      ),
    [rows],
  )
  if (result && !result.ok) return <FeedProblem result={result} />
  return (
    <div className="dv-code">
      {rows.map((row, index) => (
        <CodeLine key={index} row={row} text={texts[index]!} />
      ))}
    </div>
  )
}
