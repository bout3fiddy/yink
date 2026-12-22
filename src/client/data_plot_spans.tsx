// Stretches of time side by side: what was going on, from when to when.

import { assert } from '../shared/assert'
import type { SqlRow } from '../shared/data_feed'
import { cell_num, cell_text, domain_of, rows_packed, scale_to, ticks_of } from './data_plot_layout'
import { Axes, tone_of, type Drawn, type Frame, type Readout } from './data_plot_marks'
import { num, row_acts } from './data_widget_parts'

const axis_h = 26
const bar_h_max = 20
const bar_w_min = 4
const reach = 6

type Bar = {
  readonly row: SqlRow
  readonly x: number
  readonly y: number
  readonly w: number
}

function bars_of({ rows, w, h, meta }: Frame) {
  const sound = rows.filter((row) => cell_num(row, 'x') !== null && cell_num(row, 'x2') !== null)
  const scale = meta.x_scale ?? 'time'
  const domain = domain_of(
    sound.flatMap((row) => [num(row.x), num(row.x2)]),
    scale,
  )
  const box = { x: 0, y: 2, w, h: Math.max(20, h - axis_h - 2) }
  const x = scale_to(domain, [box.x, box.x + box.w], scale)
  const spans = sound.map((row) => {
    const from = x(num(row.x))
    return { from, to: Math.max(from + bar_w_min, x(num(row.x2))) }
  })
  const lanes = rows_packed(spans, 2)
  const pitch = Math.min(bar_h_max + 3, box.h / Math.max(1, Math.max(-1, ...lanes) + 1))
  assert(pitch > 0, 'a row has height')
  const bars = sound.map((row, index): Bar => {
    const { from, to } = spans[index]!
    return { row, x: from, w: to - from, y: box.y + box.h - (lanes[index]! + 1) * pitch }
  })
  return { bars, box, pitch, ticks: ticks_of(domain, [box.x, box.w], scale, 'count', 56) }
}

export function spans_draw(frame: Frame): Drawn {
  const { meta, active } = frame
  const { bars, box, pitch, ticks } = bars_of(frame)
  const bar_h = Math.max(2, pitch - 2)
  const read = (index: number): Readout | null => {
    const bar = bars[index]
    if (!bar) return null
    const { row, x, y, w } = bar
    return {
      x: x + w / 2,
      y,
      head: cell_text(row, 'label'),
      lines: [{ key: cell_text(row, 'sub'), tone: tone_of(row), value: '' }],
      row: row_acts(row) ? row : null,
    }
  }
  return {
    read,
    at: (px, py) =>
      read(
        bars.findIndex(
          ({ x, y, w }) => px >= x - reach && px <= x + w + reach && py >= y - 1 && py <= y + pitch,
        ),
      ),
    marks: (
      <>
        <Axes box={box} x={ticks} y={[]} meta={{ ...meta, y_label: '', x_label: '' }} />
        {bars.map(({ row, x, y, w }, index) => (
          <rect
            key={index}
            className="dp-span"
            data-tone={tone_of(row)}
            data-now={num(row.now) === 1}
            data-active={num(row.selected) === 1 || (active?.x === x + w / 2 && active.y === y)}
            x={x}
            y={y}
            width={Math.max(1, w - 1)}
            height={bar_h}
            rx={Math.min(3, bar_h / 2, w / 2)}
          />
        ))}
      </>
    ),
  }
}
