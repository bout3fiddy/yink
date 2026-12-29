import { GeoShapeGeoStyle } from '@tldraw/tlschema'
import { assert } from './assert'

export const card_geo = 'card'

export const card_corner = 36
export const card_pull = 0.78

const geo_style: { addValues(...values: string[]): void; readonly values: readonly string[] } =
  GeoShapeGeoStyle
geo_style.addValues(card_geo)
assert(geo_style.values.includes(card_geo), 'tldraw knows the card')
