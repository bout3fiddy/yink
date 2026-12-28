// A file drawn as a leaf (data_leaf_layout.ts), and the beetle at work on it. The beetle walks
// only while the file is being read, and otherwise sits where the claim points: it never
// pretends to know more than the rows say.

import './data_leaf.css'
import { useMemo, type CSSProperties, type ReactNode } from 'react'
import type { DataWidgetMeta, SqlRow } from '../shared/data_feed'
import { FeedProblem, use_feed_query, type DataFeedStore } from './data_feed'
import { leaf_place, type Hole, type LeafPlaces, type Spot } from './data_leaf_layout'
import { cell_text } from './data_plot_layout'
import { num } from './data_widget_parts'

const near_max = 6
const near_h = 116
const moods = new Set(['walk', 'test', 'judge', 'mend', 'clear', 'bitten', 'mended'])

const shell = 'M23 1C22 -15 8 -23 -5 -22C-20 -21 -29 -10 -28 3C-27 17 -15 25 0 24C13 23 24 15 23 1Z'
const head = 'M20 -12C31 -14 38 -8 38 0C38 9 30 14 20 12C24 4 24 -4 20 -12Z'
const shell_ink =
  'M20 -1C19 -17 5 -25 -8 -23C-22 -21 -31 -11 -30 1C-29 15 -17 23 -3 22C11 21 21 14 20 -1Z'
const feelers = 'M20 -1L-30 1M34 -8Q42 -15 47 -13M34 8Q43 13 47 11'
const spots = 'M6 -12h.1M-10 -14h.1M-19 -6h.1M5 11h.1M-11 13h.1M-20 8h.1'
const stitches = 'M-19 -8L-9 -4M-6 -20L-4 -9M12 -17L7 -7M21 3L10 3M12 16L6 6M-10 17L-6 7'
const small_leaf = 'M0 0C10 -20 40 -28 78 -4C48 20 14 20 0 0Z'

// Drawn once for the board, in the hand of the front door's figures: a flat colour, and an ink
// line that does not quite meet it.
function Beetle(props: {
  at?: Spot
  turn?: number
  second?: boolean
  does: string
  path?: string
}) {
  const { at, turn = 0, second = false, does, path } = props
  const place = at ? { transform: `translate(${at.x}px, ${at.y}px) rotate(${turn}deg)` } : undefined
  const walk = path ? ({ offsetPath: `path('${path}')` } as CSSProperties) : undefined
  return (
    <g style={place}>
      <g className="dl-walk" style={walk}>
        <g className="dl-beetle" data-does={does} data-second={second}>
          <g className="dl-legs">
            <path d="M12 -19L18 -31M-2 -23L-3 -35M-15 -19L-23 -29" />
            <path d="M12 19L18 31M-2 23L-3 35M-15 19L-23 29" />
          </g>
          <path className="dl-shell" d={shell} />
          <path className="dl-head" d={head} />
          <path className="dl-ink" d={`${shell_ink}${feelers}`} />
          <path className="dl-spots" d={spots} />
          <path className="dl-eyes" d="M32 -5h.1M32 6h.1" />
        </g>
      </g>
    </g>
  )
}

const hole_edge =
  'M-15 -3C-13 -14 -2 -17 7 -13C17 -9 18 2 13 10C6 18 -6 16 -12 10C-16 5 -16 1 -15 -3Z'

function HoleMark(props: { hole: Hole; mended: boolean }) {
  const { hole, mended } = props
  return (
    <g className="dl-hole" data-mended={mended}>
      <path className="dl-leader" d={`M${hole.edge.x} ${hole.edge.y}L${hole.x} ${hole.y}`} />
      <g transform={`translate(${hole.x} ${hole.y}) rotate(${hole.turn})`}>
        <path d={hole_edge} />
        {mended && <path className="dl-stitch" d={stitches} />}
      </g>
      <text className="dl-inside" x={hole.words.x} y={hole.words.y}>
        {hole.inside || hole.where}
      </text>
      {hole.inside && (
        <text className="dl-where" x={hole.words.x} y={hole.words.y + 17}>
          {hole.where}
        </text>
      )}
    </g>
  )
}

// Beside a hole, looking at it from the tip's side.
const sits = (hole: Hole): Spot => ({ x: hole.x + 52, y: hole.y - hole.side * 8 })
const faces = (hole: Hole): Spot => ({ x: hole.x - 50, y: hole.y - hole.side * 10 })

function Beetles({ places, mood }: { places: LeafPlaces; mood: string }) {
  const hole = places.holes[0]
  if (mood === 'walk' || (hole === undefined && mood !== 'clear')) {
    return <Beetle does="walk" path={places.walk} />
  }
  if (hole === undefined || mood === 'clear')
    return <Beetle does="rest" at={places.tip} turn={-8} />
  return (
    <>
      <Beetle does={mood} at={sits(hole)} turn={180} />
      {mood === 'judge' && <Beetle does="judge" at={faces(hole)} second />}
    </>
  )
}

function Near(props: { rows: readonly SqlRow[]; w: number; y: number }) {
  const { rows, w, y } = props
  const slot = w / Math.max(rows.length, 4)
  const twig = `M4 ${y - 24}C${w * 0.2} ${y + 14} ${w * 0.6} ${y - 6} ${w - 20} ${y + 6}`
  return (
    <g>
      <path className="dl-twig" d={twig} />
      {rows.map((row, index) => {
        const x = 20 + index * slot
        const label = cell_text(row, 'label')
        const most = Math.floor((slot - 16) / 7)
        return (
          <g
            key={index}
            className="dl-near"
            data-look={cell_text(row, 'look')}
            transform={`translate(${x} ${y + 2})`}
          >
            <path className="dl-leafstalk" d="M4 -4Q6 14 16 26" />
            <g transform="translate(16 26) rotate(8)">
              <path className="dl-fill" d={small_leaf} transform="translate(3 3)" />
              <path className="dl-ink" d={`${small_leaf}M4 0Q34 -8 66 -4`} />
              {cell_text(row, 'look') === 'bitten' && (
                <path className="dl-nib" d={hole_edge} transform="translate(42 -6) scale(0.5)" />
              )}
            </g>
            <text className="dl-inside" x={8} y={68}>
              {label.length > most ? `${label.slice(0, most - 1)}…` : label}
            </text>
            <text className="dl-where" x={8} y={85}>
              {cell_text(row, 'sub')}
            </text>
          </g>
        )
      })}
    </g>
  )
}

function Leaf(props: { rows: readonly SqlRow[]; w: number; h: number }): ReactNode {
  const { rows, w, h } = props
  const of = (kind: string) => rows.filter((row) => cell_text(row, 'kind') === kind)
  const main = of('leaf')[0]
  const near = of('near').slice(0, near_max)
  const room = Math.max(80, h - (near.length > 0 ? near_h : 0))
  const places = useMemo(() => {
    const part = (row: SqlRow) => ({
      label: cell_text(row, 'label'),
      line: num(row.line),
      lines: num(row.lines),
    })
    return leaf_place({
      parts: of('part').map(part),
      marks: of('mark').map(part),
      lines: num(main?.lines),
      w,
      h: room,
    })
  }, [rows, w, room])
  if (!main) return null
  const said = cell_text(main, 'mood')
  const mood = moods.has(said) ? said : 'clear'
  const mended = mood === 'mended'
  return (
    <svg
      className="dl"
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      data-mood={mood}
      aria-hidden="true"
    >
      {near.length > 0 && <Near rows={near} w={w} y={room + 8} />}
      <path className="dl-twig" d={places.stem} />
      <path className="dl-fill" d={places.outline} transform="translate(6 7)" />
      <path className="dl-ink" d={places.outline} />
      <path className="dl-rib" d={places.rib} />
      {places.veins.map((vein, index) => (
        <path key={index} className="dl-vein" d={vein.d} strokeWidth={vein.width} />
      ))}
      {places.holes.map((hole, index) => (
        <HoleMark key={index} hole={hole} mended={mended} />
      ))}
      <Beetles places={places} mood={mood} />
    </svg>
  )
}

// The same in words, for a reader that does not see the leaf.
function spoken(rows: readonly SqlRow[]): string {
  const main = rows.find((row) => cell_text(row, 'kind') === 'leaf')
  if (!main) return ''
  const marks = rows
    .filter((row) => cell_text(row, 'kind') === 'mark')
    .map((row) => `line ${cell_text(row, 'line')} in ${cell_text(row, 'label') || 'the file'}`)
  return `${cell_text(main, 'label')}, ${cell_text(main, 'lines')} lines. ${marks.join(', ')}`
}

export function LeafWidget(props: {
  store: DataFeedStore
  meta: DataWidgetMeta
  w: number
  h: number
}) {
  const { store, meta, w, h } = props
  const result = use_feed_query(store, meta.feed, meta.sql, meta.params)
  if (result && !result.ok) return <FeedProblem result={result} />
  const rows = result?.ok ? result.rows : []
  return (
    <div role="img" aria-label={spoken(rows)}>
      <Leaf rows={rows} w={w} h={h} />
    </div>
  )
}
