// Going round an answer's places. Once a reader presses a place an answer links on its words,
// a line rests over the message field: the place they are at, on pale moss as where you are
// in a list of places is, its number as on its pin, and steps to the place before and the
// next, so the places are walked without scrolling. Pressing the place's words brings the
// thread back to their line. The places pressed stay seen while the walk lasts; it ends when
// the conversation moves on. What a screen walks is its own: nothing is written to the board.

import { useContext, useEffect, useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { place_key, type ShapeComment } from '../shared/shape_comments'
import { Button } from './button'
import { icon_step_back, icon_step_next } from './icons'
import { Fold, motion_ms } from './motion'
import { PlaceGo, type Go } from './place_context'
import './place_walk.css'

export type Walk = {
  // The answer's places, and which it is at.
  readonly places: readonly ShapeComment[]
  readonly at: number
  readonly seen: ReadonlySet<string>
}

let walk: Walk | null = null
const heard = new Set<() => void>()

const answer_of = (places: readonly ShapeComment[]) => places.map(place_key).join('\n')

function walk_set(next: Walk | null) {
  walk = next
  for (const listener of heard) listener()
}

// The reader is at this place of the answer: seen now, beside those seen before in it.
export function walk_to(places: readonly ShapeComment[], at: number) {
  assert(at >= 0 && at < places.length, 'a walk is at one of its places')
  const same = walk !== null && answer_of(walk.places) === answer_of(places)
  const seen = new Set(same ? walk!.seen : [])
  seen.add(place_key(places[at]!))
  walk_set({ places, at, seen })
}

export function walk_end() {
  if (walk !== null) walk_set(null)
}

function listen(listener: () => void) {
  heard.add(listener)
  return () => heard.delete(listener)
}

export function use_walk(): Walk | null {
  return useSyncExternalStore(listen, () => walk, () => null)
}

// How a place reads in its answer: gone to now, seen, or waiting to be looked at.
export function place_state(
  current: Walk | null,
  places: readonly ShapeComment[],
  key: string,
): 'here' | 'seen' | 'waiting' {
  if (current === null || answer_of(current.places) !== answer_of(places)) return 'waiting'

  if (place_key(current.places[current.at]!) === key) return 'here'

  return current.seen.has(key) ? 'seen' : 'waiting'
}

// The thread brought back to a place's words, wherever the reader has scrolled.
function line_show(key: string) {
  const words = [...document.querySelectorAll<HTMLElement>('[data-place-key]')].find(
    (element) => element.dataset.placeKey === key,
  )
  const still = motion_ms('standard') === 0
  words?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' })
}

// `turn` names where the conversation is: a walk lasts until it moves on. The line folds open
// over the field as the walk begins, and shut as it ends.
export function PlaceWalk({ turn }: { turn: string }) {
  const current = use_walk()
  const go = useContext(PlaceGo)
  useEffect(() => walk_end, [turn])
  return (
    <Fold open={current !== null && go !== null}>
      {current !== null && go !== null && <WalkLine current={current} go={go} />}
    </Fold>
  )
}

type LineProps = { current: Walk; go: Go }

function WalkLine({ current, go }: LineProps) {
  const { places, at } = current
  const place = places[at]!
  const step = (by: number) => {
    const next = places[at + by]

    if (next === undefined) return

    go({ ids: next.ids, line: next.line })
    walk_to(places, at + by)
  }
  return (
    <div className="place-walk" role="group" aria-label="Places in the answer">
      <Button
        kind="icon"
        aria-label="Place before"
        disabled={at === 0}
        onClick={() => step(-1)}
      >
        {icon_step_back}
      </Button>
      <button
        type="button"
        className="place-walk__here"
        onClick={() => line_show(place_key(place))}
      >
        <span className="place-walk__n">{at + 1}</span>
        <span className="place-walk__words">{place.text}</span>
      </button>
      <Button
        kind="icon"
        className="place-walk__next"
        aria-label="Next place"
        disabled={at === places.length - 1}
        onClick={() => step(1)}
      >
        {icon_step_next}
      </Button>
    </div>
  )
}
