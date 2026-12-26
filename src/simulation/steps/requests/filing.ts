// A change on Home has to name the same board or project in the answer, even when many changes
// are answered at once. Leaving out a parent in a project means it is at the top.

import type { Json } from '../../world/effects'
import { clean } from '../boards'
import { fields_check, record_check } from './receipts'
import type { Rule } from './watch'

const placed = (row: Json) => ({ ...row, parent: row.parent ?? null })

export const filing_rules: readonly Rule[] = [
  { path: '/api/sessions', receipt: (world, { json }, answer) =>
    record_check(world, 'make board', { name: json.name == null ? null : clean(json.name) },
      answer.session) },
  { path: '/api/projects', receipt: (world, { json }, answer) =>
    record_check(world, 'make project', {
      name: clean(json.name), parent: json.parent ?? null, boards: [],
    }, answer.project, undefined, placed) },
  { path: '/api/sessions/rename', receipt: (world, { json }, answer) =>
    record_check(world, 'rename board', { id: json.session, name: clean(json.name) },
      answer.session) },
  { path: '/api/projects/rename', receipt: (world, { json }, answer) =>
    record_check(world, 'rename project', { id: json.project, name: clean(json.name) },
      answer.project) },
  { path: '/api/projects/move', receipt: (world, { json }, answer) =>
    record_check(world, 'move project', { id: json.project, parent: json.to },
      answer.project, undefined, placed) },
  { path: '/api/sessions/move', receipt: (world, { json }, answer) => {
    fields_check(world, 'move board', { session: json.session }, answer)
    if (json.project === null) fields_check(world, 'move board', { project: null }, answer)
    else record_check(world, 'move board', { id: json.project }, answer.project)
  } },
  { path: '/api/sessions/order', receipt: (world, { json }, answer) =>
    fields_check(world, 'order boards', { project: json.project, boards: json.boards }, answer) },
  { path: '/api/sessions/delete', receipt: (world, { json }, answer) =>
    fields_check(world, 'delete board', { deleted: json.session }, answer) },
  { path: '/api/projects/delete', receipt: (world, { json }, answer) =>
    fields_check(world, 'delete project', { deleted: json.project }, answer) },
]
