// Dials for what is left or in use, read at a glance: a figure inside three quarters of a ring,
// with its name below. A few whole things, such as machines, are steps of the ring.

import './data_dials.css'
import type { DataWidgetMeta, SqlRow } from '../shared/data_feed'
import { FeedProblem, use_feed_query, type DataFeedStore } from './data_feed'
import { dial_arcs } from './data_dials_arc'
import { num, str } from './data_widget_parts'

const size = 112
const radius = 48
const tones = new Set(['green', 'rose', 'blue', 'now'])

function Dial({ row }: { row: SqlRow }) {
  const tone = tones.has(str(row.tone)) ? str(row.tone) : 'green'
  const sub = str(row.sub)
  return (
    <li className="dv-dial" data-tone={tone}>
      <span className="dv-dial__face">
        <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          {dial_arcs(size, radius, num(row.ratio), num(row.steps)).map((each, index) => (
            <path key={index} d={each.path} data-full={each.full} />
          ))}
        </svg>
        <strong>{str(row.value_text)}</strong>
      </span>
      <span className="dv-dial__name">{str(row.label)}</span>
      {sub && <span className="dv-note">{sub}</span>}
    </li>
  )
}

export function DialsWidget({ store, meta }: { store: DataFeedStore; meta: DataWidgetMeta }) {
  const result = use_feed_query(store, meta.feed, meta.sql, meta.params)
  if (result && !result.ok) return <FeedProblem result={result} />
  const rows = result?.ok ? result.rows : []
  if (rows.length === 0) return null
  return (
    <ul className="dv-dials">
      {rows.map((row, index) => (
        <Dial key={index} row={row} />
      ))}
    </ul>
  )
}
