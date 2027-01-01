import { assert } from './assert'
import { board_default_id, board_id_pattern, type BoardSession } from './board_session'
import { project_depth_max } from './constants'

export type BoardProject = {
  readonly id: string
  readonly name: string
  readonly created_at_ms: number

  readonly parent?: string

  readonly boards: readonly string[]
}

export const project_id_pattern = /^[0-9a-f]{16}$/

export function project_of(
  projects: readonly BoardProject[],
  session: string,
): BoardProject | null {
  assert(board_id_pattern.test(session), 'a board id is well formed')
  const found = projects.filter((project) => project.boards.includes(session))
  assert(found.length <= 1, 'a board is in one project at most')
  return found[0] ?? null
}

export function project_boards(
  project: BoardProject,
  sessions: readonly BoardSession[],
): BoardSession[] {
  const inside = project.boards.flatMap((id) => sessions.filter((session) => session.id === id))
  assert(inside.length <= project.boards.length, 'only its own boards are listed')
  return inside
}

export function projects_in(
  projects: readonly BoardProject[],
  parent: string | null,
): BoardProject[] {
  assert(parent === null || project_id_pattern.test(parent), 'a parent is a project id')
  const inside = projects.filter((project) => (project.parent ?? null) === parent)
  assert(!inside.some((project) => project.id === parent), 'no project is in itself')
  return inside
}

export function projects_ordered(projects: readonly BoardProject[]): BoardProject[] {
  const ordered: BoardProject[] = []
  const visit = (parent: string | null, depth: number) => {
    for (const project of projects_in(projects, parent)) {
      ordered.push(project)

      if (depth < project_depth_max) visit(project.id, depth + 1)
    }
  }
  visit(null, 1)
  assert(ordered.length <= projects.length, 'each project is listed once')
  assert(new Set(ordered).size === ordered.length, 'no project is listed twice')
  return ordered
}

export function projects_within(projects: readonly BoardProject[], id: string): Set<string> {
  const within = new Set([id])

  for (let depth = 0; depth < project_depth_max; depth += 1) {
    for (const project of projects) {
      if (project.parent !== undefined && within.has(project.parent)) within.add(project.id)
    }
  }

  assert(within.size <= projects.length + 1, 'a project holds listed projects')
  return within
}

export function boards_within(projects: readonly BoardProject[], id: string): string[] {
  const boards: string[] = []
  const visit = (at: string, depth: number) => {
    boards.push(...(projects.find((project) => project.id === at)?.boards ?? []))

    if (depth < project_depth_max) {
      for (const inner of projects_in(projects, at)) visit(inner.id, depth + 1)
    }
  }
  visit(id, 1)
  assert(new Set(boards).size === boards.length, 'a board is in one project at most')
  assert(boards.length <= projects.flatMap((project) => project.boards).length, 'filed boards')
  return boards
}

export function project_path(projects: readonly BoardProject[], id: string): BoardProject[] {
  const path: BoardProject[] = []
  let at: string | undefined = id

  while (at !== undefined && path.length <= project_depth_max) {
    const found = projects.find((project) => project.id === at)

    if (found === undefined) break

    path.unshift(found)
    at = found.parent
  }

  assert(path.length <= project_depth_max + 1, 'a path is bounded')
  assert(path.length === 0 || path.at(-1)!.id === id, 'a path ends at the project asked for')
  return path
}

export function project_height(projects: readonly BoardProject[], id: string): number {
  const within = projects_within(projects, id)
  assert(within.has(id), 'a project is within itself')
  const depth = (project: BoardProject) => project_path(projects, project.id).length
  const base = depth(projects.find((project) => project.id === id)!)
  const deepest = Math.max(...projects.filter((p) => within.has(p.id)).map(depth))
  assert(deepest >= base, 'a project is as deep as itself')
  return deepest - base + 1
}

export function projects_removed(projects: readonly BoardProject[], id: string): BoardProject[] {
  const gone = projects.find((project) => project.id === id)

  if (gone === undefined) return [...projects]

  const lifted = projects
    .filter((project) => project.id !== id)
    .map((project) => (project.parent === id ? project_placed(project, gone.parent) : project))
  const handed = lifted.map((project) =>
    project.id === gone.parent
      ? { ...project, boards: [...project.boards, ...gone.boards] }
      : project,
  )
  assert(handed.length === projects.length - 1, 'one project is deleted')
  assert(!handed.some((project) => project.parent === id), 'nothing is left in a deleted one')
  return handed
}

export function project_placed(project: BoardProject, parent: string | undefined): BoardProject {
  assert(parent !== project.id, 'no project is in itself')
  const { parent: _, ...rest } = project
  const placed: BoardProject = parent === undefined ? rest : { ...rest, parent }
  assert(placed.parent === parent, 'the project is placed where it was asked')
  return placed
}

export function boards_loose(
  projects: readonly BoardProject[],
  sessions: readonly BoardSession[],
  arranged: readonly string[],
): BoardSession[] {
  const filed = new Set(projects.flatMap((project) => project.boards))
  const loose = sessions.filter((session) => !filed.has(session.id)).reverse()
  const placed = arranged.flatMap((id) => loose.filter((session) => session.id === id))
  const listed = [...loose.filter((session) => !arranged.includes(session.id)), ...placed]
  assert(listed.length === loose.length, 'every loose board is listed once')
  assert(listed.every((session) => !filed.has(session.id)), 'no filed board is loose')
  return listed
}

export function boards_rearranged(current: readonly string[], next: readonly string[]): boolean {
  assert(new Set(current).size === current.length, 'a list names each board once')
  const wanted = new Set(next)
  return (
    next.length === current.length &&
    wanted.size === next.length &&
    current.every((id) => wanted.has(id))
  )
}

export function projects_consistent(
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): boolean {
  const seen = new Set<string>()
  const filed = new Set<string>()

  for (const project of projects) {
    if (!project_id_pattern.test(project.id) || seen.has(project.id)) return false

    seen.add(project.id)

    for (const board of project.boards) {
      if (!ids.has(board) || filed.has(board) || board === board_default_id) return false

      filed.add(board)
    }
  }

  assert(seen.size === projects.length, 'each project was seen once')
  assert(!filed.has(board_default_id), 'the first board is filed nowhere')
  return projects.every((project) => parents_reach_top(projects, project, seen))
}

function parents_reach_top(
  projects: readonly BoardProject[],
  project: BoardProject,
  listed: ReadonlySet<string>,
): boolean {
  assert(listed.has(project.id), 'a listed project is checked')
  let at = project.parent

  for (let depth = 1; depth <= project_depth_max; depth += 1) {
    if (at === undefined) return true

    if (!listed.has(at) || at === project.id) return false

    at = projects.find((other) => other.id === at)!.parent
  }

  return false
}

export function arranged_consistent(
  arranged: readonly string[],
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): boolean {
  const filed = new Set(projects.flatMap((project) => project.boards))
  return (
    new Set(arranged).size === arranged.length &&
    arranged.every((id) => ids.has(id) && !filed.has(id))
  )
}

export type Filing = {
  readonly projects: readonly BoardProject[]
  readonly loose: readonly string[]
}

export function board_placed(
  filing: Filing,
  session: string,
  to: string | null,
  index: number,
): Filing {
  assert(board_id_pattern.test(session), 'a placed board has a valid id')
  assert(session !== board_default_id || to === null, 'the first board stays in no project')
  const projects = filing.projects.map((project) =>
    project.boards.includes(session)
      ? { ...project, boards: project.boards.filter((board) => board !== session) }
      : project,
  )
  const loose = filing.loose.filter((board) => board !== session)
  const there = to === null ? loose : projects.find((project) => project.id === to)?.boards
  assert(there !== undefined, 'a board is placed in a listed project')
  assert(!there.includes(session), 'a board leaves where it was before it is placed')
  assert(Number.isInteger(index) && index >= 0 && index <= there.length, 'a place in the list')
  const placed = [...there.slice(0, index), session, ...there.slice(index)]
  const next: Filing =
    to === null
      ? { projects, loose: placed }
      : {
          projects: projects.map((project) =>
            project.id === to ? { ...project, boards: placed } : project,
          ),
          loose,
        }
  assert(next.projects.length === filing.projects.length, 'placing a board files no project')
  return next
}

export function project_fits(
  projects: readonly BoardProject[],
  id: string,
  to: string | null,
): boolean {
  if (to === null) return true

  if (!projects.some((project) => project.id === to)) return false

  if (projects_within(projects, id).has(to)) return false

  assert(to !== id, 'no project fits in itself')
  return project_path(projects, to).length + project_height(projects, id) <= project_depth_max
}

export function project_placed_at(
  projects: readonly BoardProject[],
  id: string,
  to: string | null,
  index: number,
): BoardProject[] {
  const found = projects.find((project) => project.id === id)
  assert(found !== undefined, 'a placed project is listed')
  assert(project_fits(projects, id, to), 'a project is placed where it fits')
  const rest = projects.filter((project) => project.id !== id)
  const siblings = projects_in(rest, to)
  assert(Number.isInteger(index) && index >= 0 && index <= siblings.length, 'a place among them')
  const before = siblings[index]
  const at = before === undefined ? rest.length : rest.indexOf(before)
  const placed = [...rest.slice(0, at), project_placed(found, to ?? undefined), ...rest.slice(at)]
  assert(placed.length === projects.length, 'placing a project adds or removes none')
  assert(projects_in(placed, to)[index]?.id === id, 'the project is where it was placed')
  return placed
}
