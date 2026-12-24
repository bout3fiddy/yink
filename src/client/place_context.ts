// How words in a chat go to a place on the canvas beside them (place_go.tsx). Null where there
// is no canvas, as on Home, which is shown without loading one.

import { createContext, useContext, useState } from 'react'
import type { ShapeComment } from '../shared/shape_comments'

// `board` is named where it is not the chat's own.
export type Place = Pick<ShapeComment, 'ids' | 'line' | 'board'>

// What became of going to a place: gone to, or on its way to it on another board; its board
// is open and holds none of its shapes; or this computer has no such board.
export type Went = 'went' | 'no_shape' | 'no_board'
export type Go = (place: Place) => Went
export const PlaceGo = createContext<Go | null>(null)

const lost_words = { no_shape: ', not on the board now', no_board: ', its board is gone' }

export const place_of = ({ ids, line, board }: ShapeComment): Place => ({ ids, line, board })

// Going to one place, and the words to put after it when it could not be gone to.
export function use_place_press(place: ShapeComment) {
  const go = useContext(PlaceGo)
  const [went, went_set] = useState<Went>('went')
  const press = go && (() => {
    const now = go(place_of(place))
    went_set(now)
    return now === 'went'
  })
  return { press, lost: went === 'went' ? null : lost_words[went] }
}
