// A drawing an agent composes from plain marks: lines, arrows, areas, boxes, circles and words,
// in units of its own that stretch to the answer's width. Words keep the reader's
// size, and shrink a little with a drawing that has less room than it was drawn for.

import { useId } from 'react'
import type { Mark, PartProps } from './visual_catalog'
import { use_width } from './visual_width'

type Point = readonly [number, number]
const at = (value: number) => value.toFixed(1)

// Through every point: straight, or eased from each to the next.
function path_through(points: readonly Point[], k: number, curve: boolean): string {
  const scaled = points.map(([x, y]) => [x * k, y * k] as const)
  return scaled
    .map(([x, y], index) => {
      if (index === 0) return `M${at(x)} ${at(y)}`
      if (!curve) return `L${at(x)} ${at(y)}`
      const before = scaled[Math.max(0, index - 2)]!
      const from = scaled[index - 1]!
      const after = scaled[Math.min(scaled.length - 1, index + 1)]!
      const c1 = [from[0] + (x - before[0]) / 6, from[1] + (y - before[1]) / 6] as const
      const c2 = [x - (after[0] - from[0]) / 6, y - (after[1] - from[1]) / 6] as const
      return `C${at(c1[0])} ${at(c1[1])} ${at(c2[0])} ${at(c2[1])} ${at(x)} ${at(y)}`
    })
    .join('')
}

function MarkView({ mark, k, head }: { mark: Mark; k: number; head: string }) {
  switch (mark.kind) {
    case 'line':
      return (
        <path
          className="visual-line"
          data-tone={mark.tone ?? 'ink'}
          data-dashed={mark.dashed === true}
          markerEnd={mark.arrow ? `url(#${head})` : undefined}
          d={path_through(mark.points, k, mark.curve === true)}
        />
      )
    case 'area':
      return (
        <path
          className="visual-area"
          data-tone={mark.fill ?? 'green'}
          d={`${path_through(mark.points, k, mark.curve === true)}Z`}
        />
      )
    case 'box':
    case 'circle': {
      const look = {
        className: 'visual-shape',
        'data-tone': mark.fill ?? mark.tone ?? 'ink',
        'data-filled': mark.fill !== undefined,
        'data-dashed': mark.dashed === true,
      }
      const box = mark.kind === 'box'
      const x = (box ? mark.x + mark.w / 2 : mark.x) * k
      const y = (box ? mark.y + mark.h / 2 : mark.y) * k
      return (
        <g>
          {box ? (
            <rect
              {...look}
              x={mark.x * k}
              y={mark.y * k}
              width={mark.w * k}
              height={mark.h * k}
              rx={8}
            />
          ) : (
            <circle {...look} cx={x} cy={y} r={mark.r * k} />
          )}
          {mark.label && (
            <text x={x} y={y} textAnchor="middle" dominantBaseline="central">
              {mark.label}
            </text>
          )}
        </g>
      )
    }
    case 'text':
      return (
        <text
          x={mark.x * k}
          y={mark.y * k}
          textAnchor={mark.align ?? 'start'}
          data-strong={mark.strong === true}
          data-tone={mark.tone ?? 'ink'}
          data-said="true"
        >
          {mark.text}
        </text>
      )
  }
}

const stretch_max = 1.6
const words_least = 0.85

export function DrawingPart({ alt, width, height, marks }: PartProps<'Drawing'>) {
  const { ref, w } = use_width<HTMLDivElement>()
  const head = useId()
  const k = Math.min(stretch_max, w / width)
  return (
    <div className="visual-drawing" ref={ref}>
      {w > 0 && (
        <svg width={width * k} height={height * k} role="img" aria-label={alt}>
          <defs>
            <marker
              id={head}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path className="visual-head" d="M1 1L9 5L1 9" />
            </marker>
          </defs>
          <g style={{ fontSize: `${Math.min(1, Math.max(words_least, k))}em` }}>
            {marks.map((mark, index) => (
              <MarkView key={index} mark={mark} k={k} head={head} />
            ))}
          </g>
        </svg>
      )}
    </div>
  )
}
