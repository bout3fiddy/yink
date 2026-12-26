// The marks of each form of live plot, drawn at the places data_plot_layout.ts gives them, and
// what is read at a place on it.

import type { CSSProperties, ReactNode } from 'react'
import { assert } from '../shared/assert'
import type { DataWidgetMeta, SqlRow } from '../shared/data_feed'
import {
  between_path,
  cell_num,
  cell_text,
  domain_of,
  ends_apart,
  name_lines,
  names_place,
  nearest,
  path_of,
  scale_to,
  series_of,
  ticks_of,
  time_text,
  value_text,
  word_w,
  type Box,
  type Series,
  type Tick,
} from './data_plot_layout'
import { num, row_acts } from './data_widget_parts'

export type ReadLine = { readonly key: string; readonly tone: string; readonly value: string }
export type Readout = {
  readonly x: number
  readonly y: number
  readonly head: string
  readonly lines: readonly ReadLine[]
  // The row a press acts on, when it leads somewhere.
  readonly row: SqlRow | null
}
export type Drawn = {
  readonly marks: ReactNode
  readonly at: (x: number, y: number) => Readout | null
  readonly read: (index: number) => Readout | null
}
export type Frame = {
  readonly meta: DataWidgetMeta
  readonly rows: readonly SqlRow[]
  readonly w: number
  readonly h: number
  readonly active: Readout | null
  // The words under a plot's places, where they are names and not numbers: 0 is the first. Given
  // for a few columns, each keeps its name, in two lines where one is too narrow.
  readonly x_names?: readonly string[]
}

const tones = new Set(['rose', 'green', 'ink', 'quiet', 'blue', 'amber'])
export const tone_of = (row: SqlRow) =>
  tones.has(cell_text(row, 'tone')) ? cell_text(row, 'tone') : 'ink'
const axis_h = 26
const label_h = 22
const tick_room = 34
const tick_line = 16
const dot_r = 5
const dot_grows = 11
const dot_reach = 28
const column_w_max = 24

const x_text = (meta: DataWidgetMeta, value: number) =>
  meta.x_scale === 'time' ? time_text(value) : value_text(value, meta.x_unit ?? 'count')
const numbers = (rows: readonly SqlRow[], key: string) =>
  rows.map((row) => cell_num(row, key)).filter((value): value is number => value !== null)
const head_room = (meta: DataWidgetMeta) => (meta.y_label ? label_h + 8 : 8)
const tick_width = (ticks: readonly Tick[]) =>
  Math.max(24, ...ticks.map((tick) => word_w(tick.text) + 12))

export function Axes(props: {
  box: Box
  x: readonly Tick[]
  y: readonly Tick[]
  meta: DataWidgetMeta
}) {
  const { box, meta } = props
  const foot = box.y + box.h
  const end = box.x + box.w
  return (
    <g>
      {props.y.map(({ value, at, text }) => (
        <g key={value}>
          <line
            className={value === 0 ? 'dp-base' : 'dp-grid'}
            x1={box.x}
            x2={end}
            y1={at}
            y2={at}
          />
          <text className="dp-tick" x={box.x - 8} y={at + 4} textAnchor="end">
            {text}
          </text>
        </g>
      ))}
      {props.x.map(({ value, at, text }) => (
        <text key={value} className="dp-tick" x={at} y={foot + 19} textAnchor="middle">
          {text}
        </text>
      ))}
      <text className="dp-tick" x={0} y={box.y - 14}>
        {meta.y_label}
      </text>
      <text className="dp-tick" x={end} y={foot + 38} textAnchor="end">
        {meta.x_label}
      </text>
    </g>
  )
}

// Names along the foot, as many as stand clear of one another, counted back from the last.
function names_ticks(names: readonly string[], x: (v: number) => number): Tick[] {
  const room = Math.max(...names.map(word_w)) + 12
  const apart = names.length > 1 ? Math.abs(x(1) - x(0)) : room
  const every = Math.max(1, Math.ceil(room / Math.max(1, apart)))
  return names.flatMap((text, value) =>
    (names.length - 1 - value) % every === 0 ? [{ value, text, at: x(value) }] : [],
  )
}

function plane(frame: Frame, right: number) {
  const { meta, rows, w, h } = frame
  const x_scale = meta.x_scale ?? 'linear'
  const y_scale = meta.y_scale ?? 'linear'
  const y_domain = domain_of(numbers(rows, 'y'), y_scale)
  const x_names = frame.x_names
  const x_domain =
    x_names && x_names.length > 1
      ? ([0, x_names.length - 1] as const)
      : domain_of(numbers(rows, 'x'), x_scale)
  const top = head_room(meta)
  const foot = h - axis_h - (meta.x_label ? label_h - 4 : 0)
  const y_ticks = ticks_of(y_domain, [foot, top], y_scale, meta.y_unit ?? 'count', tick_room)
  const left = tick_width(y_ticks)
  const box = { x: left, y: top, w: Math.max(40, w - left - right), h: Math.max(20, foot - top) }
  const across = [box.x, box.x + box.w] as const
  const x = scale_to(x_domain, across, x_scale)
  return {
    box,
    x,
    y: scale_to(y_domain, [foot, top], y_scale),
    axes: (
      <Axes
        box={box}
        meta={meta}
        x={
          x_names
            ? names_ticks(x_names, x)
            : ticks_of(x_domain, across, x_scale, meta.x_unit ?? 'count', 56)
        }
        y={y_ticks}
      />
    ),
  }
}

const points_of = (all: readonly Series[], name: string) =>
  all.find((each) => each.name === name)?.runs.flat() ?? []

// What every line says at one place along the plot.
function line_read(all: readonly Series[], stop: number, meta: DataWidgetMeta): Readout | null {
  const here = all.flatMap(({ name, runs }) => {
    const point = runs
      .flat()
      .filter((each) => each.x === stop)
      .at(-1)
    return point ? [{ name, point }] : []
  })
  const first = here[0]
  if (!first) return null
  return {
    x: stop,
    y: Math.min(...here.map(({ point }) => point.y)),
    head: cell_text(first.point.row, 'label') || x_text(meta, num(first.point.row.x)),
    lines: here.map(({ name, point }) => ({
      key: name,
      tone: tone_of(point.row),
      value: value_text(num(point.row.y), meta.y_unit ?? 'count'),
    })),
    row: here.find(({ point }) => row_acts(point.row))?.point.row ?? null,
  }
}

function LineMarks(props: { series: Series; step: boolean; end_y: number; stop?: number }) {
  const { series, step, end_y, stop } = props
  const end = series.runs.at(-1)!.at(-1)!
  const here = series.runs.flat().filter((point) => point.x === stop)
  return (
    <g data-tone={tone_of(end.row)}>
      {series.runs.map((run, index) => (
        <path key={index} className="dp-line" d={path_of(run, step)} />
      ))}
      {[end, ...here.slice(-1)].map((point, index) => (
        <circle key={index} className="dp-end" cx={point.x} cy={point.y} r={dot_r} />
      ))}
      <text className="dp-name" x={end.x + 12} y={end_y + 4}>
        {cell_text(end.row, 'end') || series.name}
      </text>
    </g>
  )
}

function lines_draw(frame: Frame): Drawn {
  const { meta, rows, active } = frame
  const words = rows.map((row) => cell_text(row, 'end') || cell_text(row, 'series'))
  const { box, x, y, axes } = plane(frame, Math.max(16, ...words.map(word_w)) + 20)
  const all = series_of(rows, x, y).filter(({ runs }) => runs.length > 0)
  const ends = all.map(({ runs }) => runs.at(-1)!.at(-1)!.y)
  const end_ys = ends_apart(ends, box.y, box.y + box.h)
  const step = meta.step === true
  const stops = [...new Set(all.flatMap(({ runs }) => runs.flat().map((point) => point.x)))]
  const read = (index: number) => {
    const stop = stops[index]
    return stop === undefined ? null : line_read(all, stop, meta)
  }
  const [upper, lower] = meta.between ?? []
  return {
    read,
    at: (px, py) => {
      if (px < box.x - 12 || px > box.x + box.w + 12 || py < 0) return null
      const places = stops.map((stop) => ({ x: stop, y: 0 }))
      const index = nearest(places, { x: px, y: 0 }, Infinity)
      return index === null ? null : read(index)
    },
    marks: (
      <>
        {axes}
        {upper !== undefined && lower !== undefined && (
          <path
            className="dp-between"
            d={between_path(points_of(all, upper), points_of(all, lower), step)}
          />
        )}
        {active && (
          <line className="dp-cross" x1={active.x} x2={active.x} y1={box.y} y2={box.y + box.h} />
        )}
        {all.map((series, index) => (
          <LineMarks
            key={series.name}
            series={series}
            step={step}
            end_y={end_ys[index]!}
            stop={active?.x}
          />
        ))}
      </>
    ),
  }
}

type Dot = { readonly x: number; readonly y: number; readonly r: number; readonly label: string }
type RowDot = Dot & { readonly row: SqlRow; readonly quiet: boolean }

function dot_read(dot: RowDot, meta: DataWidgetMeta): Readout {
  const { row } = dot
  const sub = cell_text(row, 'sub')
  const y_value = value_text(num(row.y), meta.y_unit ?? 'count')
  return {
    x: dot.x,
    y: dot.y - dot.r,
    head: dot.label,
    row: row_acts(row) ? row : null,
    lines: [
      { key: meta.y_label ?? '', tone: '', value: y_value },
      { key: meta.x_label ?? '', tone: '', value: x_text(meta, num(row.x)) },
      ...(sub ? [{ key: sub, tone: tone_of(row), value: '' }] : []),
    ],
  }
}

function dots_draw(frame: Frame): Drawn {
  const { meta, active } = frame
  const { box, x, y, axes } = plane(frame, 20)
  const largest = Math.max(1, ...numbers(frame.rows, 'size'))
  const dots: RowDot[] = frame.rows.flatMap((row) => {
    const across = cell_num(row, 'x')
    const up = cell_num(row, 'y')
    if (across === null || up === null) return []
    const r = dot_r + dot_grows * Math.sqrt(Math.max(0, num(row.size)) / largest)
    return [
      {
        x: x(across),
        y: y(up),
        r,
        label: cell_text(row, 'label'),
        row,
        quiet: tone_of(row) === 'quiet' && num(row.named) === 0,
      },
    ]
  })
  const named = dots.flatMap(({ row }, index) => (num(row.named) > 0 ? [index] : []))
  const names = names_place(dots, named, { x: box.x, y: 0, w: box.w + 20, h: box.y + box.h })
  const read = (index: number) => (dots[index] ? dot_read(dots[index], meta) : null)
  return {
    read,
    at: (px, py) => {
      const index = nearest(dots, { x: px, y: py }, dot_reach)
      return index === null ? null : read(index)
    },
    marks: (
      <>
        {axes}
        {dots
          .map((dot, index) => (
            <circle
              key={index}
              className="dp-dot"
              data-tone={tone_of(dot.row)}
              data-hollow={num(dot.row.hollow) === 1}
              data-active={active?.x === dot.x && active.y === dot.y - dot.r}
              cx={dot.x}
              cy={dot.y}
              r={dot.r}
            />
          ))
          // The first rows matter most, so they lie on top.
          .reverse()}
        {[...names].map(([index, at]) => (
          <text key={index} className="dp-name dp-halo" x={at.x} y={at.y} textAnchor={at.anchor}>
            {dots[index]!.label}
          </text>
        ))}
      </>
    ),
  }
}

// One stack of columns from the ground up, the last with a round top.
function Column(props: {
  rows: readonly SqlRow[]
  x: number
  w: number
  y: (v: number) => number
}) {
  const { x, w, y } = props
  const rows = props.rows.filter((row) => num(row.y) > 0)
  let base = 0
  return rows.map((row, index) => {
    const from = y(base) - (index > 0 ? 2 : 0)
    base += num(row.y)
    const height = Math.max(1, from - y(base))
    const top = from - height
    const round = index === rows.length - 1 ? Math.min(4, height, w / 2) : 0
    const sides = `M${x} ${from}V${top + round}q0 ${-round} ${round} ${-round}`
    const d = `${sides}H${x + w - round}q${round} 0 ${round} ${round}V${from}Z`
    return <path key={index} className="dp-bar" data-tone={tone_of(row)} d={d} />
  })
}

function column_read(
  rows: readonly SqlRow[],
  at: { x: number; y: number },
  meta: DataWidgetMeta,
): Readout {
  assert(rows.length > 0, 'a column stands on a row')
  return {
    ...at,
    head: cell_text(rows[0]!, 'label') || cell_text(rows[0]!, 'x'),
    lines: rows.map((row) => ({
      key: cell_text(row, 'series'),
      tone: tone_of(row),
      value: value_text(num(row.y), meta.y_unit ?? 'count'),
    })),
    row: rows.find(row_acts) ?? null,
  }
}

// A few columns each bear their value, and need no scale. Of many, the tallest alone bears it.
const columns_told_max = 8

function column_told(totals: readonly number[], index: number): boolean {
  assert(index >= 0, 'a column has a place')
  assert(index < totals.length, 'a column has a total')
  if (totals.length <= columns_told_max) return true
  return totals[index]! > 0 && totals.indexOf(Math.max(...totals)) === index
}

function columns_draw(frame: Frame): Drawn {
  const { meta, rows, w, h, active } = frame
  const slots = new Map<string, SqlRow[]>()
  for (const row of rows) {
    const name = cell_text(row, 'x')
    slots.set(name, [...(slots.get(name) ?? []), row])
  }
  const names = [...slots.keys()]
  const totals = names.map((name) => slots.get(name)!.reduce((sum, row) => sum + num(row.y), 0))
  // The tallest column bears its value, so it may fill the plot.
  const domain = [0, Math.max(1e-9, ...totals)] as const
  const unit = meta.y_unit ?? 'count'
  const top = head_room(meta) + 12
  const few = names.length <= columns_told_max
  const lines =
    few && frame.x_names
      ? names.map((name) => name_lines(name, w / Math.max(1, names.length) - 4))
      : names.map((name) => [name])
  const foot = h - axis_h - (lines.some((each) => each.length > 1) ? tick_line : 0)
  const y = scale_to(domain, [foot, top], 'linear')
  const y_ticks = few ? [] : ticks_of(domain, [foot, top], 'linear', unit, tick_room)
  const left = few ? 0 : tick_width(y_ticks)
  const box = { x: left, y: top, w: Math.max(40, w - left - (few ? 0 : 4)), h: foot - top }
  const slot_w = box.w / Math.max(1, names.length)
  const bar_w = Math.max(3, Math.min(column_w_max, slot_w * 0.7))
  const widest = Math.max(0, ...names.map(word_w))
  const every = few && frame.x_names ? 1 : Math.max(1, Math.ceil((widest + 8) / slot_w))
  const middle = (index: number) => box.x + (index + 0.5) * slot_w
  const read = (index: number) => {
    const each = slots.get(names[index] ?? '')
    return each ? column_read(each, { x: middle(index), y: y(totals[index]!) }, meta) : null
  }
  return {
    read,
    at: (px, py) => {
      if (px < box.x || px >= box.x + box.w || py < 0) return null
      return read(Math.floor((px - box.x) / slot_w))
    },
    marks: (
      <>
        <Axes box={box} x={[]} y={y_ticks} meta={meta} />
        {few && <line className="dp-base" x1={0} x2={w} y1={foot} y2={foot} />}
        {names.map((name, index) => (
          <g key={name} className="dp-column" data-active={active?.x === middle(index)}>
            <Column rows={slots.get(name)!} x={middle(index) - bar_w / 2} w={bar_w} y={y} />
            {column_told(totals, index) && (
              <text
                className="dp-name dp-halo"
                x={middle(index)}
                y={y(totals[index]!) - 6}
                textAnchor="middle"
              >
                {value_text(totals[index]!, unit)}
              </text>
            )}
            {(names.length - 1 - index) % every === 0 && (
              <text className="dp-tick" x={middle(index)} y={foot + 19} textAnchor="middle">
                {lines[index]!.map((line, at) => (
                  <tspan key={at} x={middle(index)} dy={at * tick_line}>
                    {line}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        ))}
      </>
    ),
  }
}

// A heat grid's columns may stand in named groups, a little apart.
function heat_places({ rows, w, h }: Frame) {
  const down = [...new Set(rows.map((row) => cell_text(row, 'y')))]
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const names = groups.get(cell_text(row, 'x_group')) ?? []
    groups.set(cell_text(row, 'x_group'), [...new Set([...names, cell_text(row, 'x')])])
  }
  const across = [...groups.values()].flat()
  const grouped = across.length > 0 && !groups.has('')
  const left = Math.max(0, ...down.map(word_w)) + 14
  const top = grouped ? 56 : 28
  const parting = grouped ? 14 : 0
  const cell_w = (w - left - parting * (groups.size - 1)) / Math.max(1, across.length)
  const cell_h = (h - top) / Math.max(1, down.length)
  const group_at = (name: string) => [...groups.values()].findIndex((each) => each.includes(name))
  const x_of = (name: string) => left + across.indexOf(name) * cell_w + group_at(name) * parting
  const y_of = (name: string) => top + down.indexOf(name) * cell_h
  const cells = rows.map((row) => ({
    row,
    x: x_of(cell_text(row, 'x')),
    y: y_of(cell_text(row, 'y')),
  }))
  return {
    down,
    across,
    groups: grouped ? groups : new Map(),
    top,
    cell_w,
    cell_h,
    x_of,
    y_of,
    cells,
  }
}

type HeatPlaces = ReturnType<typeof heat_places>

function HeatHeads({ places }: { places: HeatPlaces }) {
  const { down, across, groups, top, cell_w, cell_h, x_of, y_of } = places
  return (
    <>
      {[...groups].map(([group, names]) => (
        <g key={group}>
          <text className="dp-name" x={x_of(names[0]!)} y={14}>
            {group}
          </text>
          <line
            className="dp-base"
            x1={x_of(names[0]!)}
            x2={x_of(names.at(-1)!) + cell_w - 2}
            y1={24}
            y2={24}
          />
        </g>
      ))}
      {across.map((name) => (
        <text
          key={name}
          className="dp-tick"
          x={x_of(name) + cell_w / 2 - 1}
          y={top - 10}
          textAnchor="middle"
        >
          {name}
        </text>
      ))}
      {down.map((name) => (
        <text key={name} className="dp-name" x={0} y={y_of(name) + cell_h / 2 + 4}>
          {name}
        </text>
      ))}
    </>
  )
}

function heat_draw(frame: Frame): Drawn {
  const { active } = frame
  const places = heat_places(frame)
  const { cells, cell_w, cell_h } = places
  const read = (index: number): Readout | null => {
    const cell = cells[index]
    if (!cell) return null
    const { row, x, y } = cell
    const value = cell_text(row, 'label') || '0'
    return {
      x: x + cell_w / 2,
      y,
      head: `${cell_text(row, 'y')}, ${cell_text(row, 'x')}`,
      lines: [{ key: cell_text(row, 'sub'), tone: '', value }],
      row: row_acts(row) ? row : null,
    }
  }
  return {
    read,
    at: (px, py) =>
      read(cells.findIndex(({ x, y }) => px >= x && px < x + cell_w && py >= y && py < y + cell_h)),
    marks: (
      <>
        <HeatHeads places={places} />
        {cells.map(({ row, x, y }, index) => {
          const heat = Math.max(0, Math.min(1, num(row.value)))
          const mix = heat === 0 ? 0 : Math.round(8 + heat * 84)
          const middle = x + cell_w / 2
          return (
            <g
              key={index}
              className="dp-cell"
              data-deep={heat > 0.52}
              data-active={active?.x === middle && active.y === y}
            >
              <rect
                style={{ '--dp-heat': `${mix}%` } as CSSProperties}
                x={x}
                y={y}
                width={Math.max(1, cell_w - 2)}
                height={Math.max(1, cell_h - 2)}
                rx={1}
              />
              <text x={middle - 1} y={y + cell_h / 2 + 4} textAnchor="middle">
                {cell_text(row, 'label')}
              </text>
            </g>
          )
        })}
      </>
    ),
  }
}

export const forms_plain = {
  line: lines_draw,
  scatter: dots_draw,
  columns: columns_draw,
  heat: heat_draw,
}
