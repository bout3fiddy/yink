import { createContext, useContext, useState } from 'react'
import type { ShapeComment } from '../shared/shape_comments'

export type Place = Pick<ShapeComment, 'ids' | 'line' | 'board'>

export type Went = 'went' | 'no_shape' | 'no_board'
export type Go = (place: Place) => Went
export const PlaceGo = createContext<Go | null>(null)

const lost_words = { no_shape: ', not on the board now', no_board: ', its board is gone' }

export const place_of = ({ ids, line, board }: ShapeComment): Place => ({ ids, line, board })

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
