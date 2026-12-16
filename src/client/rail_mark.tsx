// What the list of boards shows right after a board's name, and after a folded project's: a tally
// of what waits there, in the order it came. Each answer not yet read on this device is a short
// evergreen stroke, each question an agent waits on the person to answer an amber one, and every
// fifth is tied across the four before it. Past ten it says the number instead, amber while any
// question waits. While an agent works, a sprout stroke is drawn after them over and over, and
// the answer it brings stands in its place. Drawn here, moved only by `rail_mark.css`, so a
// reader who asked for stillness sees the strokes drawn. The words are said by the row or the
// heading the tally sits in (`mark_words`).

import './rail_mark.css'
import { assert } from '../shared/assert'
import type { Tally } from './chat_lanes'

export type { Tally }

export const tally_none: Tally = { marks: [], more: false }

// Past this many marks the tally says their number.
export const tally_strokes_max = 10

// One stroke's place in a tally of strokes, and how wide that many strokes are, all in pixels:
// four strokes a hand's width apart, then the fifth across them, and room before the next five.
const stroke_pitch = 6
const gate_pitch = 32
const tally_height = 16

// Where a stroke begins and ends, from the foot: the nib lands where it begins.
type Stroke = readonly [x1: number, y1: number, x2: number, y2: number]

export function tally_stroke(index: number): Stroke {
  assert(Number.isSafeInteger(index) && index >= 0, 'a stroke has a place')
  assert(index <= tally_strokes_max, 'a tally of strokes is short')
  const gate = 1 + Math.floor(index / 5) * gate_pitch
  const within = index % 5

  if (within === 4) return [gate - 1, 12, gate + 25, 5]

  const x = gate + 1 + within * stroke_pitch
  return [x, 13, x + 3, 3]
}

const path = ([x1, y1, x2, y2]: Stroke) => `M${x1} ${y1}L${x2} ${y2}`

export function tally_width(strokes: number): number {
  assert(Number.isSafeInteger(strokes) && strokes >= 1, 'a tally has a stroke')
  const last = strokes - 1
  const gate = 1 + Math.floor(last / 5) * gate_pitch
  return last % 5 === 4 ? gate + 27 : gate + 1 + (last % 5) * stroke_pitch + 5
}

// What the tally shows: its strokes, or past ten their number, and whether that number is
// amber because a question waits.
export type TallyShown =
  | { readonly kind: 'strokes'; readonly marks: Tally['marks'] }
  | { readonly kind: 'number'; readonly count: string; readonly asks: boolean }

export function tally_shown(tally: Tally): TallyShown {
  const { marks, more } = tally
  const asks = marks.includes('question')

  if (marks.length <= tally_strokes_max && !more) return { kind: 'strokes', marks }

  return { kind: 'number', count: `${marks.length}${more ? '+' : ''}`, asks }
}

// Several boards' tallies as one, for the project that holds them: each in its own order.
export function tally_sum(tallies: readonly Tally[]): Tally {
  const marks = tallies.flatMap((tally) => tally.marks)
  return { marks, more: tallies.some((tally) => tally.more) }
}

type MarkProps = { tally: Tally; working: boolean }

export function RailMark({ tally, working }: MarkProps) {
  const shown = tally_shown(tally)
  const strokes = shown.kind === 'strokes' ? shown.marks.length : 0
  const answers = tally.marks.filter((kind) => kind === 'answer').length

  if (tally.marks.length === 0 && !working) return null

  const drawn = strokes + (working ? 1 : 0)
  const width = tally_width(Math.max(drawn, 1))
  const work = tally_stroke(strokes)
  return (
    <span
      className="rail__mark"
      aria-hidden="true"
      data-testid="rail-tally"
      data-answers={answers}
      data-questions={tally.marks.length - answers}
      data-working={working || undefined}
    >
      {shown.kind === 'number' && (
        <span className="rail__tally-count" data-asks={shown.asks || undefined}>
          {shown.count}
        </span>
      )}
      {drawn > 0 && (
        <svg
          className="rail__tally"
          width={width}
          height={tally_height}
          viewBox={`0 0 ${width} ${tally_height}`}
        >
          {shown.kind === 'strokes' &&
            shown.marks.map((kind, index) => (
              <path
                key={index}
                className="rail__tally-stroke"
                data-kind={kind}
                d={path(tally_stroke(index))}
                pathLength={1}
              />
            ))}
          {working && (
            <g className="rail__tally-working">
              <circle className="rail__tally-nib" cx={work[0]} cy={work[1]} r={1} />
              <path
                className="rail__tally-stroke"
                data-kind="working"
                d={path(work)}
                pathLength={1}
              />
            </g>
          )}
        </svg>
      )}
    </span>
  )
}

// A board's row says too whether an agent is there, as its dot shows (`.rail__listening`).
export function mark_words({ tally, working, listening, sleeping }: WordsProps): string {
  const answers = tally.marks.filter((kind) => kind === 'answer').length
  const questions = tally.marks.length - answers
  const more = tally.more ? ' or more' : ''
  const asked = `, ${questions} ${questions === 1 ? 'question' : 'questions'}`
  const said = `, ${answers}${more} new ${answers === 1 && !more ? 'answer' : 'answers'}`
  const connected = sleeping ? ', agent sleeping' : ', agent listening'
  const agent = working ? ', agent working' : listening ? connected : ''
  return `${agent}${questions > 0 ? asked : ''}${answers > 0 ? said : ''}`
}

type WordsProps = MarkProps & { listening?: boolean; sleeping?: boolean }
