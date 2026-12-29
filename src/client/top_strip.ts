import type { Role } from '../shared/constants'

export function strip_folds_here(role: Role): boolean {
  return role === 'draw'
}

export function strip_open(open_on: string | null, active: string | null): boolean {
  return active !== null && open_on === active
}

export type StripPress = 'canvas' | 'strip' | 'elsewhere'

export function strip_folds(happened: StripPress | 'escape', opened: boolean): boolean {
  if (opened) return false

  return happened === 'canvas' || happened === 'escape'
}
