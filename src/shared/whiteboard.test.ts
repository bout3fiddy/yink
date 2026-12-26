import { expect, test } from 'bun:test'
import { board_name_clean } from './board_session'
import { event_request_complete } from './whiteboard'

const half = '\ud83d'
const session = '0000000000000001'
const request_id = '00000000-0000-7aaa-8000-000000000001'

const viewing = {
  request_id,
  text: 'Look at the board I was viewing.',
  viewing_board: session,
  viewing_board_name: half,
  include_sketch: false,
}

test('the name of the board being viewed may hold half a character, as kept', () => {
  expect(board_name_clean(half, 80)).toBe(half)
  expect(event_request_complete(viewing)).toBe(true)
  expect(event_request_complete({ ...viewing, viewing_board: 'default' })).toBe(true)
  expect(event_request_complete({ ...viewing, viewing_board_name: 'plain name' })).toBe(true)
  expect(event_request_complete({ ...viewing, viewing_board_name: 'a\x01b' })).toBe(false)
  expect(event_request_complete({ ...viewing, viewing_board_name: '' })).toBe(false)
  expect(event_request_complete({ ...viewing, viewing_board_name: 'a'.repeat(121) })).toBe(false)
  expect(event_request_complete({ ...viewing, viewing_board: 'nope' })).toBe(false)
})
