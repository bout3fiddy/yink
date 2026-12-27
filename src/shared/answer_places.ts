// Whether an answer already leads to the canvas: words linked to shapes, comments pinned to
// them, or a picture, drawing or button in a visual that names the shapes it is of. One that does
// needs no button of Yink's own under it.

import { answer_pinned } from './agent_marks'
import { assert } from './assert'
import { drawn_parts } from './drawn_asks'
import { place_named, places_inline } from './shape_comments'

export function answer_leads(text: string): boolean {
  assert(typeof text === 'string', 'an answer is text')
  if (!text.includes('shape:')) return false
  if (places_inline(text).length > 0 || answer_pinned(text) !== null) return true

  return drawn_parts(text).some((part) => {
    const of = part?.props?.of
    return typeof of === 'string' && place_named('Place', of) !== null
  })
}
