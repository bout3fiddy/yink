import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { credential_pattern, owner_pattern } from './whiteboard'

export type TakeoverAction = 'inspect' | 'attach'

export function takeover_scope(
  action: TakeoverAction,
  session: string,
  owner: string,
  revision: string,
) {
  assert(board_id_pattern.test(session) && owner_pattern.test(owner), 'unambiguous board and owner')
  assert(
    action === 'inspect' ? revision === '' : credential_pattern.test(revision),
    'only a commit proof names a revision',
  )
  return `takeover:1:${action}:${session}:${owner}:${revision}`
}
