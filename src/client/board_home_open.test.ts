import { describe, expect, test } from 'bun:test'
import { board_home_close, board_home_open_on, board_home_set } from './board_home_open'

const here = '0123456789abcdef'
const next = 'fedcba9876543210'

describe('a board chosen from a list opens on its home', () => {
  // Regression, 2026-12-19: a board chosen from the list opened on a page, and its home could be
  // found only behind its name in the top strip. The boundary is the board left as the next one
  // opens: leaving must not put away the home the choice has just opened.
  test('leaving a board keeps the home of the board chosen next', () => {
    board_home_set(here)
    board_home_set(next)
    board_home_close(here)
    expect(board_home_open_on()).toBe(next)
    board_home_set(null)
  })

  test('leaving a board puts its own home away', () => {
    board_home_set(here)
    board_home_close(here)
    expect(board_home_open_on()).toBe(null)
  })
})
