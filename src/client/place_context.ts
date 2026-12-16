// How words in a chat go to a place on the canvas beside them (place_go.tsx). Null where there
// is no canvas, as on Home, which is shown without loading one.

import { createContext } from 'react'

export type Place = { readonly ids: readonly string[]; readonly line?: number }

// Going to a place from the chat: false when none of its shapes is on this screen now.
export type Go = (place: Place) => boolean
export const PlaceGo = createContext<Go | null>(null)
