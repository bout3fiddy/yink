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

test('agent-bound request text refuses bidi controls and tag characters', async () => {
  const { request_text_valid } = await import('./whiteboard')
  const { comment_text_clean } = await import('./shape_comments')
  const hidden = [
    '\u061c', '\u200e', '\u200f', '\u202a', '\u202b',
    '\u202c', '\u202d', '\u202e', '\u2066', '\u2067',
    '\u2068', '\u2069', '\u{e0000}', '\u{e0041}', '\u{e007f}',
  ]
  for (const mark of hidden) expect(request_text_valid(`Fine${mark} words`)).toBe(false)
  expect(request_text_valid('Fine words')).toBe(true)
  expect(request_text_valid('👩\u200d💻 Fine words')).toBe(true)
  expect(comment_text_clean('Fine\u202ewords\u{e0041}')).toBe('Fine words')
})

test('saved agent words from an older build open without hidden marks', async () => {
  const { BoardEvents } = await import('../server/board_events')
  const { workflows_read } = await import('../server/workflow_store')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { envelope_decode, envelope_encode } = await import('../server/storage')
  const { take_text } = await import('./take')
  const disk = new SimulatedDisk()
  const rid = '00000000-0000-7000-8000-000000000001'
  const take = '00000000-0000-7000-8000-000000000002'
  const text = take_text(take, 'visible words')
  BoardEvents.open(disk).queue('sketch_notify', 'f'.repeat(16), 0, rid, {
    request_id: rid,
    text,
    include_sketch: true,
  })
  const saved = envelope_decode(disk.read('events.state')!, 'events')
  if (!saved.ok) throw Error('the fixture journal is whole')
  const journal = JSON.parse(new TextDecoder().decode(saved.envelope.payload))
  journal.events[0].text = take_text(take, 'visible\u202e words')
  journal.events[0].heard = 'spoken\u202e words'
  disk.write_atomic('events.state', envelope_encode({
    kind: 'events',
    label: '-',
    payload: new TextEncoder().encode(JSON.stringify(journal)),
  }))
  expect(BoardEvents.open(disk).latest()).toMatchObject({ text, heard: 'spoken words' })
  journal.events[0].text = ' '
  delete journal.events[0].heard
  disk.write_atomic('events.state', envelope_encode({
    kind: 'events',
    label: '-',
    payload: new TextEncoder().encode(JSON.stringify(journal)),
  }))
  expect(BoardEvents.open(disk).latest()?.text).toBe(' ')
  const workflow_disk = new SimulatedDisk()
  const state = {
    version: 0, cursor: 0, runs: [],
    workflows: [{
      id: 'a'.repeat(16), name: 'Read\u202e boards',
      board: 'default',
      recipe: 'Summarize\u202e the board.',
      schedule: {
        days: [1], minute: 540, due_ms: 1, on: true, from: null, until: null,
        done: { at_ms: 0, why: 'Finished\u202e now.' },
      },
      created_at_ms: 0,
      done_means: 'Finished\u202e whole.',
    }],
  }
  workflow_disk.write_atomic('workflows.state', envelope_encode({
    kind: 'workflows',
    label: '-',
    payload: new TextEncoder().encode(JSON.stringify(state)),
  }))
  expect(workflows_read(workflow_disk).workflows[0]?.schedule?.done?.why).toBe('Finished now.')
  expect(workflows_read(workflow_disk).workflows[0]).toMatchObject({
    name: 'Read boards',
    recipe: 'Summarize the board.',
    done_means: 'Finished whole.',
  })
})

test('an answer or a said word refuses hidden bidi and tag marks', async () => {
  const { reply_text_valid, work_said_valid, work_steps_valid } = await import('./whiteboard')
  const hidden = ['\u061c', '\u202e', '\u202a', '\u2066', '\u{e0041}']
  for (const mark of hidden) {
    expect(reply_text_valid(`Done${mark} the board`)).toBe(false)
    expect(reply_text_valid(`Done\u202e${mark}`)).toBe(false)
    expect(work_said_valid([{ at_ms: 0, text: `Step${mark} along` }])).toBe(false)
    expect(work_steps_valid([{ at_ms: 0, text: `Step${mark} along` }])).toBe(false)
  }
  expect(reply_text_valid('Done. The board is clean.')).toBe(true)
  expect(reply_text_valid('👩\u200d💻 Done')).toBe(true)
  expect(reply_text_valid('Done\n\nFinished.')).toBe(true)
  expect(reply_text_valid('   ')).toBe(false)
  expect(work_said_valid([{ at_ms: 0, text: 'Step along' }])).toBe(true)
  expect(work_steps_valid([{ at_ms: 0, text: 'Step along' }])).toBe(true)
})

test('shared words and questions refuse C1 control characters', async () => {
  const { question_valid, reply_text_valid, request_text_valid } = await import('./whiteboard')
  const { comment_text_clean } = await import('./shape_comments')
  const key = '00000000-0000-7000-8000-000000000011'
  const c1 = ['\u007f', '\u0085', '\u009b', '\u009f']
  for (const mark of c1) {
    expect(request_text_valid(`Fine${mark} words`)).toBe(false)
    expect(reply_text_valid(`Done${mark} the board`)).toBe(false)
    expect(question_valid({ key, text: `Approve${mark} now?`, choices: ['Yes', 'No'] })).toBe(false)
    expect(question_valid({ key, text: 'Approve now?', choices: [`Yes${mark}`, 'No'] })).toBe(false)
  }
  expect(comment_text_clean('Fine\u009bwords')).toBe('Fine words')
  expect(request_text_valid('Fine\twords\nnext')).toBe(true)
  expect(reply_text_valid('Done\tnow\nnext')).toBe(true)
  expect(question_valid({ key, text: 'Approve now?', choices: ['Yes', 'No'] })).toBe(true)
})

test('working status and steps refuse hidden control and surrogate marks', async () => {
  const { event_message_valid, request_text_clean, work_steps_valid } = await import('./whiteboard')
  const hidden = ['\x00', '\x1b', '\ud800', '\x9b', '‮', '\u{e0041}']
  for (const mark of hidden) {
    expect(event_message_valid('working', `Next${mark} step`)).toBe(false)
    expect(work_steps_valid([{ at_ms: 0, text: `Step${mark} along` }])).toBe(false)
  }
  expect(request_text_clean('Next\x00\x1b\ud800‮\u{e0041} step')).toBe('Next step')
  expect(request_text_clean('Fine\twords\nnext')).toBe('Fine\twords\nnext')
  expect(event_message_valid('working', 'Reading the sketch')).toBe(true)
  expect(event_message_valid('working', 'Reading 😀\nnext')).toBe(true)
  expect(work_steps_valid([{ at_ms: 0, text: 'Step along' }])).toBe(true)
})
