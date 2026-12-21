import { describe, expect, test } from 'bun:test'
import type { AgentNow } from '../shared/board_agents_now'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import { board_folder_path, jump_search } from './jump_search'

const boards: BoardSession[] = [
  { id: '1111111111000001', name: 'Board UX/UI Design', named_by: 'person', created_at_ms: 100 },
  { id: '1111111111000002', name: 'Issues', named_by: 'person', created_at_ms: 200 },
  { id: '1111111111000003', name: 'Liquid Software', named_by: 'person', created_at_ms: 300 },
]

const projects: BoardProject[] = [
  { id: 'proj-root', name: 'Yink dev', created_at_ms: 1, boards: [] },
  {
    id: 'proj-tech',
    name: 'Tech',
    parent: 'proj-root',
    created_at_ms: 2,
    boards: ['1111111111000001', '1111111111000002', '1111111111000003'],
  },
]

const agents: AgentNow[] = [
  {
    board: '1111111111000002',
    id: 'm-pipit-1',
    name: 'Pipit',
    state: 'working',
    text: 'Checking retry backoff',
    page: null,
    page_name: null,
    since_ms: 400,
    step_ms: 500,
  },
  {
    board: '1111111111000001',
    id: 'm-wren-1',
    name: 'Wren',
    state: 'idle',
    text: '',
    page: null,
    page_name: null,
    since_ms: 0,
    step_ms: 0,
  },
]

describe('jump_search', () => {
  test('builds nested folder path from root to parent', () => {
    expect(board_folder_path(projects, '1111111111000002')).toBe('Yink dev / Tech')
  })

  test('matches deeply nested board by name prefix and surfaces its agents', () => {
    const res = jump_search({
      query: 'iss',
      boards,
      projects,
      agents,
      visits: [],
      about: { '1111111111000002': 'App bugs and regressions' },
      active_board: '1111111111000001',
    })
    expect(res.boards.map((b) => b.name)).toEqual(['Issues'])
    expect(res.boards[0]?.path).toBe('Yink dev / Tech')
    expect(res.agents.map((a) => a.agent.name)).toEqual(['Pipit'])
  })

  test('matches board by About sentence when user forgets the board name', () => {
    const res = jump_search({
      query: 'regressions',
      boards,
      projects,
      agents,
      visits: [],
      about: { '1111111111000002': 'App bugs and regressions' },
      active_board: null,
    })
    expect(res.boards.map((b) => b.name)).toEqual(['Issues'])
  })

  test('orders empty query by recent visits first', () => {
    const res = jump_search({
      query: '',
      boards,
      projects,
      agents,
      visits: [
        { board: '1111111111000003', page: 'page:1', name: 'Main', at_ms: 900 },
        { board: '1111111111000002', page: 'page:2', name: 'Bugs', at_ms: 500 },
      ],
      about: {},
      active_board: null,
    })
    expect(res.boards.map((b) => b.name)).toEqual([
      'Liquid Software',
      'Issues',
      'Board UX/UI Design',
    ])
  })
})
