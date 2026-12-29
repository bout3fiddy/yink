import { assert } from './assert'
import { member_label_valid } from './board_member'
import { unplain_pattern } from './multiplayer'

export const model_pattern = /^[a-z0-9][a-z0-9.-]{0,63}$/u

export const efforts = [
  'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent',
] as const
export type Effort = (typeof efforts)[number]
export const effort_valid = (value: unknown): value is Effort =>
  efforts.some((level) => level === value)

export type Thinker = {
  readonly id: string
  readonly name: string
  readonly about: string
  readonly efforts?: readonly Effort[]
  readonly level_required?: true
}

export type Thinkers = { readonly models: readonly Thinker[]; readonly chosen: string }

export const thinkers_max = 3
export const offer_max = 16
export const thinker_name_max = 40
export const thinker_about_max = 160

export function thinkers_checked(
  value: unknown,
  agents_max: number,
): Record<string, Thinkers> | null {
  assert(agents_max > 0, 'some agents may be offered')

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const entries = Object.entries(value)

  if (entries.length > agents_max) return null

  const offered: Record<string, Thinkers> = {}

  for (const [agent, thinkers] of entries) {
    if (!member_label_valid(agent) || !thinkers_valid(thinkers)) return null

    offered[agent] = thinkers
  }

  assert(Object.keys(offered).length === entries.length, 'every agent offered is read')
  return offered
}

function thinkers_valid(value: unknown): value is Thinkers {
  if (typeof value !== 'object' || value === null) return false

  const { models, chosen } = value as { models?: unknown; chosen?: unknown }

  if (!Array.isArray(models) || models.length === 0 || models.length > offer_max) {
    return false
  }

  const valid = models.every(thinker_valid)
  const offered = valid && models.some((model: Thinker) => model.id === chosen)
  const named = typeof chosen === 'string' && model_pattern.test(chosen)
  assert(!offered || named, 'the model it starts with has a plain name')
  return offered
}

function thinker_valid(value: unknown): value is Thinker {
  if (typeof value !== 'object' || value === null) return false

  if ('level_required' in value && (value.level_required !== true || !('efforts' in value))) {
    return false
  }

  if ('efforts' in value) {
    const levels = value.efforts
    if (!Array.isArray(levels) || !levels.length || levels.length > efforts.length) return false
    if (!levels.every(effort_valid) || new Set(levels).size !== levels.length) return false
  }

  const { id, name, about } = value as { id?: unknown; name?: unknown; about?: unknown }
  return (
    typeof id === 'string' &&
    model_pattern.test(id) &&
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= thinker_name_max &&
    !unplain_pattern.test(name) &&
    typeof about === 'string' &&
    about.length <= thinker_about_max &&
    !unplain_pattern.test(about)
  )
}

export type ThinkingShown = {
  readonly efforts: readonly Effort[]
  readonly effort?: Effort
  readonly wanted?: Effort
}

export type ThinkingWanted = { readonly model: string; readonly effort?: Effort }

export function thinking_shown_valid(value: unknown): value is ThinkingShown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const { efforts: levels, effort, wanted } = value as Record<string, unknown>

  if (!Array.isArray(levels) || levels.length === 0 || levels.length > efforts.length) return false

  const offered = levels.every(effort_valid) && new Set(levels).size === levels.length

  if (!offered || Object.keys(value).length > 3) return false

  for (const level of [effort, wanted]) {
    if (level !== undefined && !levels.includes(level as Effort)) return false
  }
  return true
}

export function thinking_wanted_valid(value: unknown): value is ThinkingWanted {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const { model, effort } = value as Record<string, unknown>
  const keys = Object.keys(value).length
  return (
    typeof model === 'string' &&
    model_pattern.test(model) &&
    (effort === undefined || effort_valid(effort)) &&
    keys === 1 + Number(effort !== undefined)
  )
}
