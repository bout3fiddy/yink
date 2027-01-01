import { assert } from '../shared/assert'
import { board_default_id } from '../shared/board_session'
import {
  board_placed,
  project_fits,
  project_of,
  project_placed_at,
  projects_in,
  type Filing,
} from '../shared/board_project'

export type Held = { readonly kind: 'board' | 'project'; readonly id: string }

export type Place = { readonly to: string | null; readonly index: number }

export type Over =
  | { readonly kind: 'board'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'loose' }
  | { readonly kind: 'end' }

export function place_of(filing: Filing, held: Held): Place {
  if (held.kind === 'board') {
    const to = project_of(filing.projects, held.id)?.id ?? null
    const index = list_of(filing, to).indexOf(held.id)
    assert(index >= 0, 'a held board is listed')
    return { to, index }
  }

  const project = filing.projects.find((one) => one.id === held.id)
  assert(project !== undefined, 'a held project is listed')
  const to = project.parent ?? null
  const index = projects_in(filing.projects, to).indexOf(project)
  assert(index >= 0, 'a held project is among those of its place')
  return { to, index }
}

export function place_over(
  filing: Filing,
  held: Held,
  over: Over,
  lower: boolean,
  stand: string | null,
): Place | null {
  return held.kind === 'board'
    ? board_over(filing, held.id, over, lower, stand)
    : project_over(filing, held.id, over, lower, stand)
}

function board_over(
  filing: Filing,
  id: string,
  over: Over,
  lower: boolean,
  stand: string | null,
): Place | null {
  const place = ((): Place => {
    if (over.kind === 'board') {
      assert(over.id !== id, 'the held board is not under itself')
      const to = project_of(filing.projects, over.id)?.id ?? null
      const index = without(list_of(filing, to), id).indexOf(over.id)
      assert(index >= 0, 'a board under the finger is listed')
      return { to, index: lower ? index + 1 : index }
    }

    if (over.kind === 'project') return { to: over.id, index: 0 }

    if (over.kind === 'loose') return { to: null, index: 0 }

    const to = stand !== null && filing.projects.some((one) => one.id === stand) ? stand : null
    return { to, index: without(list_of(filing, to), id).length }
  })()

  return id === board_default_id && place.to !== null ? null : place
}

function project_over(
  filing: Filing,
  id: string,
  over: Over,
  lower: boolean,
  stand: string | null,
): Place | null {
  const { projects } = filing
  const last = (to: string | null): Place => ({
    to,
    index: projects_in(projects, to).filter((one) => one.id !== id).length,
  })
  const place = ((): Place => {
    if (over.kind === 'project') {
      assert(over.id !== id, 'the held project is not under itself')

      if (lower) return { to: over.id, index: 0 }

      const to = projects.find((one) => one.id === over.id)?.parent ?? null
      const index = projects_in(projects, to).filter((one) => one.id !== id)
      return { to, index: index.findIndex((one) => one.id === over.id) }
    }

    if (over.kind === 'board') return last(project_of(projects, over.id)?.id ?? null)

    if (over.kind === 'loose') return last(null)

    const listed = stand !== null && projects.some((one) => one.id === stand) ? stand : null
    return last(listed)
  })()

  assert(place.index >= 0, 'a place is counted from the top')
  return project_fits(projects, id, place.to) ? place : null
}

export function place_last(filing: Filing, held: Held, to: string | null): Place {
  const there =
    held.kind === 'board'
      ? list_of(filing, to)
      : projects_in(filing.projects, to).map((project) => project.id)
  return { to, index: without(there, held.id).length }
}

export function place_found(filing: Filing, held: Held): Place | null {
  if (held.kind === 'board') {
    const to = project_of(filing.projects, held.id)?.id ?? null
    const index = list_of(filing, to).indexOf(held.id)
    return index < 0 ? null : { to, index }
  }

  const project = filing.projects.find((one) => one.id === held.id)

  if (project === undefined) return null

  const to = project.parent ?? null
  const index = projects_in(filing.projects, to).findIndex((one) => one.id === held.id)
  return index < 0 ? null : { to, index }
}

export function place_fit(filing: Filing, held: Held, place: Place): Place {
  const to =
    place.to !== null && filing.projects.some((one) => one.id === place.to) ? place.to : null
  const there =
    held.kind === 'board'
      ? without(list_of(filing, to), held.id)
      : projects_in(filing.projects, to).filter((one) => one.id !== held.id)
  return { to, index: Math.min(place.index, there.length) }
}

export function filing_with(filing: Filing, held: Held, place: Place): Filing {
  if (held.kind === 'board') return board_placed(filing, held.id, place.to, place.index)

  return {
    projects: project_placed_at(filing.projects, held.id, place.to, place.index),
    loose: filing.loose,
  }
}

export function places_same(a: Place, b: Place): boolean {
  return a.to === b.to && a.index === b.index
}

function list_of(filing: Filing, to: string | null): readonly string[] {
  if (to === null) return filing.loose

  const project = filing.projects.find((one) => one.id === to)
  assert(project !== undefined, 'a list of boards is a listed project’s')
  return project.boards
}

function without(list: readonly string[], id: string): string[] {
  return list.filter((one) => one !== id)
}
