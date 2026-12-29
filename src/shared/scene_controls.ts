import { assert } from './assert'
import {
  native_view_controls_bytes_max,
  native_view_mark_bytes_max,
  scene_control_label_length_max,
  scene_control_options_count_max,
  scene_controls_count_max,
} from './constants'

export const scene_control_kinds = ['choice', 'steps', 'toggle'] as const
export type SceneControlKind = (typeof scene_control_kinds)[number]

export const toggle_options: readonly SceneControlOption[] = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
]

export const control_value_pattern = /^[A-Za-z0-9_-]{1,40}$/
export const control_id_pattern = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/

export type SceneControlOption = { value: string; label: string }

export type SceneControl = {
  id: string
  kind: SceneControlKind
  label: string
  options: SceneControlOption[]
}

export type SceneCondition = { control: string; values: string[] }

export type SceneTap = { control: string; value: string }

export type ViewState = Readonly<Record<string, string>>

export type ViewTap = { shape_id: string; control: string; value: string }

export type ViewStateRead =
  { ok: true; state: ViewState } | { ok: false; path: string; message: string }

export type SceneControlJson = {
  id: string
  kind: SceneControlKind
  label: string
  options?: SceneControlOption[]
}

const indexes = new WeakMap<readonly SceneControl[], ReadonlyMap<string, ReadonlySet<string>>>()

export function control_values(controls: readonly SceneControl[]) {
  const cached = indexes.get(controls)

  if (cached) return cached

  const index = new Map<string, ReadonlySet<string>>()

  for (const { id, options } of controls) {
    const values = new Set(options.map((option) => option.value))
    assert(values.size === options.length, 'validation rejected duplicate option values')
    assert(values.size >= 2, 'each indexed control offers a choice')
    index.set(id, values)
  }

  assert(index.size === controls.length, 'validated control ids are unique')
  indexes.set(controls, index)
  return index
}

export function view_state_rest(controls: readonly SceneControl[]): ViewState {
  assert(controls.length < native_view_controls_bytes_max, 'every declaration occupied bytes')
  const state: Record<string, string> = {}

  for (const control of controls) {
    const first = control.options[0]
    assert(first !== undefined, 'a control has a value at rest')
    state[control.id] = first.value
  }

  assert(Object.keys(state).length === controls.length, 'one value for each control')
  return state
}

export function view_states_count(controls: readonly SceneControl[]): number {
  assert(controls.length <= scene_controls_count_max, 'controls are bounded')
  let count = 1

  for (const control of controls) {
    assert(control.options.length <= scene_control_options_count_max, 'options are bounded')
    count *= control.options.length
  }

  assert(Number.isSafeInteger(count) && count >= 1, 'the count is exact')
  return count
}

export function conditions_hold(conditions: readonly SceneCondition[], state: ViewState): boolean {
  assert(conditions.length < native_view_mark_bytes_max, 'every predicate occupied bytes')

  for (const condition of conditions) {
    const value = state[condition.control]
    assert(value !== undefined, 'a valid condition names a control of the state')

    if (!condition.values.includes(value)) return false
  }

  return true
}

export function view_state_read(controls: readonly SceneControl[], value: unknown): ViewStateRead {
  const state: Record<string, string> = { ...view_state_rest(controls) }

  if (value === null || value === undefined) return { ok: true, state }

  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, path: 'state', message: 'Expected an object of control values.' }
  }

  const index = control_values(controls)

  for (const [key, chosen] of Object.entries(value as Record<string, unknown>)) {
    const options = index.get(key)

    if (options === undefined) {
      return { ok: false, path: `state.${key.slice(0, 40)}`, message: 'Unknown control.' }
    }

    if (typeof chosen !== 'string' || !options.has(chosen)) {
      const values = Array.from(options).join(', ')
      return { ok: false, path: `state.${key}`, message: `Expected one of: ${values}.` }
    }

    assert(Object.hasOwn(state, key), 'a known control has a value at rest')
    state[key] = chosen
  }

  assert(Object.keys(state).length === controls.length, 'one value for each control')
  return { ok: true, state }
}

export function scene_controls_write(controls: readonly SceneControl[]): SceneControlJson[] {
  const written = controls.map((control): SceneControlJson => {
    const { id, kind, label } = control

    if (kind === 'toggle') {
      assert(control.options.length === toggle_options.length, 'a toggle elides two options')
      return { id, kind, label }
    }

    return { id, kind, label, options: control.options.map((option) => ({ ...option })) }
  })
  assert(written.length === controls.length, 'every control is written')
  assert(
    controls.every((control) => control.label.length <= scene_control_label_length_max),
    'labels are bounded',
  )
  return written
}
