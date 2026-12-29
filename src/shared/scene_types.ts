import type { SceneCondition, SceneControl, SceneTap } from './scene_controls'

export const scene_format = 'tldraw-sync.scene.v1'

export const scene_bases = ['sketch', 'canvas'] as const
export type SceneBasis = (typeof scene_bases)[number]

export const scene_element_types = [
  'text',
  'geo',
  'path',
  'stroke',
  'arrow',
  'group',
  'sketch',
] as const
export type SceneElementType = (typeof scene_element_types)[number]

export const scene_colors = [
  'black',
  'grey',
  'light-violet',
  'violet',
  'blue',
  'light-blue',
  'yellow',
  'orange',
  'green',
  'light-green',
  'light-red',
  'red',
  'white',
] as const
export type SceneColor = (typeof scene_colors)[number]
export const scene_sizes = ['m', 's', 'l', 'xl'] as const
export type SceneSize = (typeof scene_sizes)[number]
export const scene_fonts = ['draw', 'sans', 'serif', 'mono'] as const
export type SceneFont = (typeof scene_fonts)[number]
export const scene_fills = ['none', 'semi', 'solid', 'pattern'] as const
export type SceneFill = (typeof scene_fills)[number]
export const scene_dashes = ['draw', 'solid', 'dashed', 'dotted'] as const
export type SceneDash = (typeof scene_dashes)[number]
export const scene_text_aligns = ['start', 'middle', 'end'] as const
export type SceneTextAlign = (typeof scene_text_aligns)[number]
export const scene_label_aligns = ['middle', 'start', 'end'] as const
export type SceneLabelAlign = (typeof scene_label_aligns)[number]
export const scene_geos = [
  'rectangle',
  'ellipse',
  'oval',
  'diamond',
  'triangle',
  'pentagon',
  'hexagon',
  'octagon',
  'star',
  'rhombus',
  'rhombus-2',
  'trapezoid',
  'cloud',
  'heart',
  'x-box',
  'check-box',
  'arrow-right',
  'arrow-left',
  'arrow-up',
  'arrow-down',
] as const
export type SceneGeo = (typeof scene_geos)[number]
export const scene_arrowheads = [
  'arrow',
  'none',
  'triangle',
  'square',
  'dot',
  'pipe',
  'diamond',
  'inverted',
  'bar',
] as const
export type SceneArrowhead = (typeof scene_arrowheads)[number]

export const scene_routes = ['arc', 'elbow'] as const
export type SceneRoute = (typeof scene_routes)[number]

export type ScenePoint = { x: number; y: number }

export const ink_stroke_types = ['draw', 'highlight'] as const
export type InkStrokeType = (typeof ink_stroke_types)[number]

export type InkStroke = {
  type: InkStrokeType
  x: number
  y: number
  rotation: number
  opacity: number
  props: Record<string, unknown>
}

export type SceneEnd =
  | { kind: 'point'; x: number; y: number }
  | { kind: 'element'; id: string; anchor: ScenePoint | null }

type Common = {
  id: string
  parent: string | null
  rotation: number
  opacity: number
  visible_when: SceneCondition[]
  on_tap: SceneTap | null
}

export type SceneText = Common & {
  type: 'text'
  x: number
  y: number
  text: string

  w: number | null
  color: SceneColor
  size: SceneSize
  font: SceneFont
  align: SceneTextAlign
}

export type SceneGeoShape = Common & {
  type: 'geo'
  geo: SceneGeo
  x: number
  y: number
  w: number
  h: number
  text: string
  color: SceneColor
  label_color: SceneColor
  fill: SceneFill
  dash: SceneDash
  size: SceneSize
  font: SceneFont
  align: SceneLabelAlign
  vertical_align: SceneLabelAlign
}

export type ScenePath = Common & {
  type: 'path'
  points: ScenePoint[]

  curved: boolean
  color: SceneColor
  dash: SceneDash
  size: SceneSize
}

export type SceneStroke = Common & {
  type: 'stroke'
  points: ScenePoint[]
  closed: boolean
  color: SceneColor
  fill: SceneFill
  dash: SceneDash
  size: SceneSize
}

export type SceneArrow = Common & {
  type: 'arrow'
  from: SceneEnd
  to: SceneEnd
  text: string
  color: SceneColor
  label_color: SceneColor
  dash: SceneDash
  size: SceneSize
  font: SceneFont
  route: SceneRoute

  bend: number
  arrowhead_start: SceneArrowhead
  arrowhead_end: SceneArrowhead
}

export type SceneGroup = Common & { type: 'group' }

export type SceneSketch = Common & {
  type: 'sketch'
  strokes: string[]

  x: number | null
  y: number | null

  w: number | null
  h: number | null
  source_hash: string | null

  ink: InkStroke[] | null
}

export type SceneElement =
  SceneText | SceneGeoShape | ScenePath | SceneStroke | SceneArrow | SceneGroup | SceneSketch

export type SceneProposal = {
  snapshot: string
  base_revision: number
  agent: string
  summary: string
  session: string
  title: string | null
  basis: SceneBasis

  controls: SceneControl[]
  elements: SceneElement[]
}
