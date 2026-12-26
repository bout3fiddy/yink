// A chart in an answer: the canvas's own plots (data_plot_marks.tsx), fed by the numbers the
// answer holds in place of a query. A mouse at rest or a tap reads the nearest mark.

import './data_plot.css'
import { useMemo, useState } from 'react'
import type { DataWidgetMeta, SqlRow } from '../shared/data_feed'
import { forms_plain, type Drawn, type Readout } from './data_plot_marks'
import type { PartProps, Tone } from './visual_catalog'
import { use_width } from './visual_width'

// Ours first, then ink and stone: rosehip marks trouble, so it is only ever asked for.
const tones: readonly Tone[] = ['green', 'ink', 'quiet', 'blue', 'amber', 'ink']
const chart_h = 220

function rows_of({ form, x, series }: PartProps<'Chart'>): SqlRow[] {
  return series.flatMap(({ name, values, tone }, at) =>
    values.map((value, index) => {
      const across = x[index]!
      const named = typeof across === 'string'
      return {
        x: form === 'line' && named ? index : across,
        y: value,
        series: name,
        sub: name,
        tone: tone ?? tones[at]!,
        label: form === 'scatter' ? name : String(across),
      }
    }),
  )
}

const local = (node: Element, x: number, y: number) => {
  const { left, top } = node.getBoundingClientRect()
  return { x: x - left, y: y - top }
}

export function ChartPart(props: PartProps<'Chart'>) {
  const { form, x, series, unit, x_label, y_label } = props
  const { ref, w } = use_width<HTMLDivElement>()
  const [place, set_place] = useState<{ x: number; y: number } | null>(null)
  const rows = useMemo(() => rows_of(props), [props])
  const meta = useMemo<DataWidgetMeta>(
    () => ({ kind: 'plot', feed: 'answer', form, x_label, y_label, y_unit: unit }),
    [form, x_label, y_label, unit],
  )
  const named = form !== 'scatter' && x.some((one) => typeof one === 'string')
  const x_names = named ? x.map(String) : undefined
  const draw = (active: Readout | null): Drawn =>
    forms_plain[form]({ meta, rows, w, h: chart_h, active, x_names })
  const still = w > 0 ? draw(null) : null
  const active = place && still ? still.at(place.x, place.y) : null
  const drawn = active ? draw(active) : still
  const told = form !== 'line' && series.length > 1
  return (
    <div className="dp visual-chart">
      {told && (
        <p className="dp-legend">
          {series.map(({ name, tone }, at) => (
            <span key={name}>
              <i data-form={form} data-tone={tone ?? tones[at]} />
              {name}
            </span>
          ))}
        </p>
      )}
      <div
        ref={ref}
        className="dp-plot"
        style={{ height: chart_h }}
        onPointerMove={(event) => {
          if (event.pointerType !== 'mouse') return
          set_place(local(event.currentTarget, event.clientX, event.clientY))
        }}
        onPointerLeave={(event) => event.pointerType === 'mouse' && set_place(null)}
        onClick={(event) => set_place(local(event.currentTarget, event.clientX, event.clientY))}
      >
        {drawn && (
          <svg viewBox={`0 0 ${w} ${chart_h}`} width={w} height={chart_h} aria-hidden="true">
            {drawn.marks}
          </svg>
        )}
        {active && <Read read={active} w={w} />}
      </div>
      <ul className="visually-hidden">
        {series.map(({ name, values }) => (
          <li key={name}>
            {name}: {values.map((value, at) => `${x[at]} ${value ?? 'not measured'}`).join(', ')}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Read({ read, w }: { read: Readout; w: number }) {
  const top = Math.max(0, read.y - 24)
  const side = read.x > w * 0.6 ? { right: w - read.x + 14, top } : { left: read.x + 14, top }
  return (
    <div className="dp-read" style={side}>
      <strong>{read.head}</strong>
      {read.lines.map((line, at) => (
        <span key={at}>
          {line.tone && <i data-tone={line.tone} />}
          {line.value && <b>{line.value}</b>} {line.key}
        </span>
      ))}
    </div>
  )
}
