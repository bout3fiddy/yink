import { createContext, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { project_id_pattern } from '../shared/board_project'
import { path_draw } from '../shared/constants'

export type Screen = 'board' | 'home' | 'settings' | 'project'

export type Place = 'home' | 'settings' | `project-${string}`

export const path_home = path_draw
export const path_settings = `${path_draw}?at=settings`
const project_word = 'project-'

export function place_project(place: Place): string | null {
  return place.startsWith(project_word) ? place.slice(project_word.length) : null
}

export function place_named(search: string): Place {
  assert(search === '' || search.startsWith('?'), 'a query begins with its mark')
  const at = new URLSearchParams(search).get('at') ?? ''

  if (at === 'settings') return at

  const project = at.startsWith(project_word) ? at.slice(project_word.length) : ''
  return project_id_pattern.test(project) ? `project-${project}` : 'home'
}

export function place_path(to: Place, search: string): string {
  assert(search === '' || search.startsWith('?'), 'a query begins with its mark')
  const query = new URLSearchParams(search)

  if (to === 'home') query.delete('at')
  else query.set('at', to)

  const kept = query.toString()
  assert(place_named(kept === '' ? '' : `?${kept}`) === to, 'an address names its place')
  return kept === '' ? path_draw : `${path_draw}?${kept}`
}

export type RailOpener = {
  toggle: RefObject<HTMLButtonElement>
  rail: string
  open: boolean
  narrow: boolean
  waiting: number
  onOpen: () => void
}
export const RailOpenContext = createContext<RailOpener | null>(null)
