import { useCallback, useState } from 'react'
import { assert } from '../shared/assert'
import { project_id_pattern } from '../shared/board_project'
import type { Role } from '../shared/constants'

const stand_param = 'in'

export function project_href(_role: Role, id: string): string {
  assert(project_id_pattern.test(id), 'a project id is well formed')
  const search = typeof window === 'undefined' ? '' : window.location.search
  const query = new URLSearchParams(search)
  query.delete('at')
  query.set(stand_param, id)
  return `/?${query}`
}

export function use_stand(role: Role): [string | null, (id: string | null) => void] {
  const key = `tldraw-sync.stand.${role}`
  const [stand, stand_set_raw] = useState<string | null>(() => stand_first(key))
  const stand_set = useCallback(
    (id: string | null) => {
      assert(id === null || project_id_pattern.test(id), 'the list stands in a project or none')
      stand_set_raw(id)
      stand_store(key, id)
    },
    [key],
  )
  return [stand, stand_set]
}

function stand_first(key: string): string | null {
  const linked = new URLSearchParams(window.location.search).get(stand_param)

  if (linked !== null && project_id_pattern.test(linked)) {
    stand_store(key, linked)
    return linked
  }

  try {
    const stored = window.localStorage.getItem(key)
    return stored !== null && project_id_pattern.test(stored) ? stored : null
  } catch {
    return null
  }
}

function stand_store(key: string, id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, id)
  } catch {
  }
}
