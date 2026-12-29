import { assert } from '../shared/assert'
import { JsonReader, type Json } from '../shared/json_reader'
import { view_controls_key, view_shape_key } from '../shared/native_views'
import {
  conditions_hold,
  control_values,
  view_state_read,
  view_state_rest,
  type SceneCondition,
  type SceneControl,
  type SceneTap,
  type ViewState,
} from '../shared/scene_controls'
import { native_mark_read, native_controls_read } from '../server/scene_control_reader'

export type ShapeView = { readonly when: readonly SceneCondition[]; readonly tap: SceneTap | null }

export type ViewInEffect = { readonly controls: readonly SceneControl[]; readonly state: ViewState }

const shape_view_none: ShapeView = { when: [], tap: null }

const controls_read_cache = new WeakMap<object, readonly SceneControl[] | null>()
const shape_view_cache = new WeakMap<object, { controls: object; view: ShapeView }>()

export function views_controls_read(meta: unknown): readonly SceneControl[] | null {
  if (meta === null || typeof meta !== 'object' || !Object.hasOwn(meta, view_controls_key)) {
    return null
  }

  const cached = controls_read_cache.get(meta)

  if (cached !== undefined) return cached

  const value = (meta as Json)[view_controls_key]
  const reader = new JsonReader()
  const read = Array.isArray(value) && value.length > 0 ? native_controls_read(reader, value) : []
  const controls = reader.problem === null && read.length > 0 ? read : null
  controls_read_cache.set(meta, controls)
  return controls
}

export function shape_view_read(meta: unknown, controls: readonly SceneControl[]): ShapeView {
  if (meta === null || typeof meta !== 'object' || !Object.hasOwn(meta, view_shape_key)) {
    return shape_view_none
  }

  const cached = shape_view_cache.get(meta)

  if (cached !== undefined && cached.controls === controls) return cached.view

  const reader = new JsonReader()
  const mark = native_mark_read(reader, (meta as Json)[view_shape_key], controls)
  const view = reader.problem === null ? mark : shape_view_none
  shape_view_cache.set(meta, { controls, view })
  assert(view.when.length <= controls.length, 'each condition names a distinct control')
  return view
}

export function shape_view_shown(view: ShapeView, effect: ViewInEffect): boolean {
  return conditions_hold(view.when, effect.state)
}

export function view_in_effect(
  controls: readonly SceneControl[],
  chosen: ViewState,
  at_rest: boolean,
): ViewInEffect {
  assert(controls.length > 0, 'a drawing with views has controls')
  const rest = view_state_rest(controls)

  if (at_rest) return { controls, state: rest }

  const read = view_state_read(controls, chosen)
  return { controls, state: read.ok ? read.state : rest }
}

export function view_after_choice(
  effect: ViewInEffect,
  control: string,
  value: string,
): ViewState | null {
  if (!control_values(effect.controls).get(control)?.has(value)) return null

  return { ...effect.state, [control]: value }
}
