import { describe, expect, test } from 'bun:test'
import type { AgentNow } from '../shared/board_agents_now'
import type { LatestEntry } from '../shared/board_latest'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import {
  board_origin_label,
  board_project_words,
  global_chats_build,
  global_chats_filter,
} from './global_chats'
import type { Room } from './chat_lanes'

const boards: BoardSession[] = [
  { id: '1111111111111111', name: 'Board UX/UI Design', named_by: 'person', created_at_ms: 1 },
  { id: '2222222222222222', name: 'Liquid Software', named_by: 'person', created_at_ms: 2 },
  { id: '3333333333333333', name: 'Architecture', named_by: 'person', created_at_ms: 3 },
  { id: '4444444444444444', name: 'Architecture', named_by: 'person', created_at_ms: 4 },
  { id: '5555555555555555', name: 'Full Stack Engineer II', named_by: 'person', created_at_ms: 5 },
]

const projects: BoardProject[] = [
  { id: 'p-yink', name: 'Yink dev', boards: [], created_at_ms: 1 },
  {
    id: 'p-tech',
    name: 'Tech',
    parent: 'p-yink',
    boards: ['1111111111111111', '4444444444444444'],
    created_at_ms: 2,
  },
  {
    id: 'p-sym',
    name: 'Symbiote',
    boards: ['2222222222222222', '3333333333333333'],
    created_at_ms: 3,
  },
  { id: 'p-job', name: 'Job Hunt', boards: [], created_at_ms: 4 },
  { id: 'p-study', name: 'Interview Study', parent: 'p-job', boards: [], created_at_ms: 5 },
  {
    id: 'p-booking',
    name: 'Booking',
    parent: 'p-study',
    boards: ['5555555555555555'],
    created_at_ms: 6,
  },
]

describe('board_origin_label and board_project_words', () => {
  test('uses plain board name when unique and disambiguates duplicates with project', () => {
    expect(board_origin_label('2222222222222222', boards, projects)).toBe('Liquid Software')
    expect(board_origin_label('3333333333333333', boards, projects)).toBe(
      'Architecture in Symbiote',
    )
    expect(board_origin_label('4444444444444444', boards, projects)).toBe(
      'Architecture in Yink dev',
    )
  })

  test('formats nested project words without slashes or dots', () => {
    expect(board_project_words(projects, '1111111111111111')).toBe('Tech in Yink dev')
    expect(board_project_words(projects, '5555555555555555')).toBe('Booking in Interview Study')
    expect(board_project_words(projects, '3333333333333333')).toBe('Symbiote')
  })
})

const local_rooms: Room[] = [
  {
    lane: 'Birch',
    here: 'Birch',
    names: ['Birch'],
    last: 'Your story matches both the code and telemetry.',
    at_ms: 5000,
    unread: 0,
  },
  {
    lane: 'Wren',
    here: 'Wren',
    names: ['Wren'],
    last: 'Phone layout ready.',
    at_ms: 4500,
    unread: 2,
  },
  {
    lane: 'old-fern',
    here: null,
    names: ['Fern'],
    last: 'Old board note.',
    at_ms: 2000,
    unread: 0,
  },
]

const agents: AgentNow[] = [
  {
    board: '1111111111111111',
    id: 'm-1',
    name: 'Birch',
    state: 'idle',
    text: '',
    page: null,
    page_name: null,
    since_ms: 0,
    step_ms: 0,
  },
  {
    board: '2222222222222222',
    id: 'm-2',
    name: 'Reed',
    state: 'asks',
    text: 'Should the sync engine merge or replace?',
    page: null,
    page_name: null,
    since_ms: 4000,
    step_ms: 4800,
  },
  {
    board: '3333333333333333',
    id: 'm-3',
    name: 'Alder',
    state: 'idle',
    text: '',
    page: null,
    page_name: null,
    since_ms: 0,
    step_ms: 0,
  },
]

const entries: LatestEntry[] = [
  {
    board: '3333333333333333',
    seq: 5,
    chat: 'm-3',
    who: 'Alder',
    text: 'Updated the local store diagram.',
    page: null,
    page_name: null,
    at_ms: 4700,
  },
  {
    board: '4444444444444444',
    seq: 2,
    chat: 'm-4',
    who: 'Moss',
    text: 'Checked reconnect budget.',
    page: null,
    page_name: null,
    at_ms: 3000,
  },
]

const sample_data = global_chats_build({
  screen_board: '1111111111111111',
  chat_board: '1111111111111111',
  local_rooms,
  local_named: ['Birch', 'Wren', 'Fern'],
  open_lane: 'Birch',
  local_connected: (room) => room.here !== null,
  local_working: () => false,
  local_asking: () => false,
  local_sleeping: () => false,
  boards,
  projects,
  agents,
  entries,
  presence: {},
  named_by_board: {
    '2222222222222222': ['Reed'],
    '3333333333333333': ['Alder'],
    '4444444444444444': ['Moss'],
  },
  reads_for: () => ({ all: 0, lanes: {} }),
})

describe('global_chats_build and global_chats_filter', () => {
  test('groups chats into on_board, other_boards and earlier, each with its news first', () => {
    expect(sample_data.on_board.map((item) => item.name)).toEqual(['Wren', 'Birch'])
    expect(sample_data.other_boards.map((item) => item.name)).toEqual(['Reed', 'Alder'])
    expect(sample_data.other_boards[0]!.asking).toBe(true)
    expect(sample_data.other_boards[1]!.origin).toBe('Architecture in Symbiote')
    expect(sample_data.other_boards[1]!.unread).toBe(1)
    expect(sample_data.earlier.map((item) => item.name)).toEqual(['Moss', 'Fern'])
    expect(sample_data.earlier[0]!.origin).toBe('Architecture in Yink dev')
    expect(sample_data.other_unread).toBe(3)
  })

  test('filters active chats, earlier chats, and quiet boards to start fresh', () => {
    const filtered = global_chats_filter(sample_data, boards, projects, 'arch')
    expect(filtered.active.map((item) => item.name)).toEqual(['Alder'])
    expect(filtered.earlier.map((item) => item.name)).toEqual(['Moss'])
    expect(filtered.start_boards.map((item) => item.board)).toEqual(['4444444444444444'])
    expect(filtered.start_boards[0]!.project_words).toBe('Tech in Yink dev')

    const nested = global_chats_filter(sample_data, boards, projects, 'booking')
    expect(nested.active).toEqual([])
    expect(nested.start_boards.map((item) => item.title)).toEqual(['Full Stack Engineer II'])
  })

  test('offers start_on_screen when viewing an empty board while chatting with another', () => {
    const cross = global_chats_build({
      screen_board: '5555555555555555',
      chat_board: '1111111111111111',
      local_rooms,
      local_named: ['Birch', 'Wren', 'Fern'],
      open_lane: 'Birch',
      local_connected: (room) => room.here !== null,
      local_working: () => false,
      local_asking: () => false,
      local_sleeping: () => false,
      boards,
      projects,
      agents,
      entries,
      presence: {},
      named_by_board: {},
      reads_for: () => ({ all: 0, lanes: {} }),
    })
    expect(cross.on_board).toEqual([])
    expect(cross.start_on_screen).toEqual({
      board: '5555555555555555',
      title: 'Full Stack Engineer II',
      project_words: 'Booking in Interview Study',
    })
  })
})

test('lists the agents of this board and of the others by how active they are', () => {
  // Joined in the worst order: asleep first, with news. Aster's later step does not lift it
  // over Zinnia, at work before it.
  const names = ['Gone', 'Asleep', 'Awake', 'Zinnia', 'Aster', 'Asks']
  const room = (name: string, index: number): Room => ({
    lane: name,
    here: name,
    names: [name],
    last: 'Words.',
    at_ms: name === 'Aster' ? 9900 : 9000 - index,
    unread: name === 'Asleep' ? 3 : 0,
  })
  const working = ['Zinnia', 'Aster', 'Asks']
  const other = (name: string, index: number): AgentNow => ({
    board: '2222222222222222',
    id: `m-${name}`,
    name,
    state: name === 'Asks' ? 'asks' : working.includes(name) ? 'working' : 'idle',
    text: '',
    page: null,
    page_name: null,
    since_ms: 1000,
    step_ms: name === 'Aster' ? 9900 : 9000 - index,
  })
  const data = global_chats_build({
    screen_board: '1111111111111111',
    chat_board: '1111111111111111',
    local_rooms: names.map(room),
    local_named: names,
    open_lane: 'Asleep',
    local_connected: (one) => one.here !== 'Gone',
    local_working: (one) => working.includes(one.lane),
    local_asking: (one) => one.lane === 'Asks',
    local_sleeping: (one) => one.lane === 'Asleep',
    boards,
    projects,
    agents: names.slice(1).map(other),
    entries: [],
    presence: { '2222222222222222': { listening: names.slice(1), sleeping: ['Asleep'] } },
    named_by_board: {},
    reads_for: () => ({ all: 0, lanes: {} }),
  })
  const active = ['Asks', 'Zinnia', 'Aster', 'Awake', 'Asleep']
  expect(data.on_board.map((item) => item.name)).toEqual([...active, 'Gone'])
  expect(data.other_boards.map((item) => item.name)).toEqual(active)
})
