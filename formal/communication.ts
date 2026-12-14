import { strict as assert } from 'node:assert'
import { row_key, thread_entries, type Local } from '../src/client/chat_thread'
import { BoardEvents } from '../src/server/board_events'
import { BoardTakes } from '../src/server/board_takes'
import { ask_state } from '../src/shared/board_asks'
import { chat_item, type ChatItem } from '../src/shared/board_chat'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { VirtualTime } from '../src/simulation/virtual_time'
import { compare, type Machine } from './edges'

const request_id = '00000000-0001-7000-8000-000000000000'
const send = { kind: 'sketch_notify', request_id, text: 'one', include_sketch: false } as const
const id = '1'.repeat(36)

// Local persistence and the network are the environment. The journal, polling
// projection, thread deduplication, unread mark and Home status are production.
function chat(): Machine {
  const disk = new SimulatedDisk()
  let journal = BoardEvents.open(disk)
  let local = 'flight'
  let read = false
  let field = ''
  let items: ChatItem[] = []
  return {
    read() {
      const events = journal.chat().events
      const first = events[0]
      const host = first?.state === 'updated' ? 'answered' : first?.state ?? 'empty'
      const home = first ? ask_state(first, 0) : 'none'
      const state = local === 'receipt' ? 'queued' : local === 'doubt' ? 'unconfirmed' : 'sending'
      const locals: Local[] = local === 'none' ? [] : [{ send, state, detail: '', at_ms: 1 }]
      const rows = thread_entries(items, locals, Number(read))
      const visible = rows.filter((entry) => entry.type === 'mine').length
      const mine = rows.find((entry) => entry.type === 'mine')
      const rowKey = mine && row_key(mine)
      const replies = rows.filter((entry) => entry.type === 'answer')
      const row = items[0]
      const snapshot = row?.checked ? 'reviewed' : row?.state === 'updated' ? 'answered' : row?.state
      return {
        host, home, count: events.length, checked: first?.checked_at_ms !== undefined,
        row: !mine ? 'none' : rowKey === request_id ? 'request' : 'event',
        items: snapshot ?? 'empty', local, field, read, visible, replies: replies.length,
        unread: replies.some((entry) => entry.unread),
      }
    },
    actions: {
      Commit() {
        const next = journal.latest() ? '2'.repeat(36) : id
        const result = journal.queue(send.kind, 'a'.repeat(16), 1, next, send)
        assert(typeof result === 'object' && result.id === id)
        local = 'saved'
      },
      Retry() { local = 'flight' },
      Confirm() { local = 'receipt' },
      Lose() { local = 'doubt' },
      Type() { field = 'two' },
      Refuse() { field = field ? 'both' : 'one'; local = 'none' },
      Restart() { journal = BoardEvents.open(disk) },
      Reload() {
        items = []
        local = ['none', 'receipt'].includes(local) ? 'none' : 'doubt'
      },
      Answer() {
        journal.stream_next(new Set())
        journal.ack(id, 'received')
        journal.ack(id, 'updated', 'answer', { revision: 1, now_ms: 2 })
      },
      Poll() {
        items = journal.chat().events.map((event) => chat_item(event))
        if (items.length && ['doubt', 'receipt'].includes(local)) local = 'none'
      },
      Check() { journal.check(id, journal.latest()!.checked_at_ms === undefined, 3) },
      Open() { read = true },
    },
  }
}

function speech(): Machine {
  const disk = new SimulatedDisk()
  const reopen = () => new BoardTakes(disk, new VirtualTime())
  let takes = reopen()
  let listening = false
  let given = false
  const audio = Buffer.from([26, 69, 223, 163, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).toString('base64')
  function final(words: string) {
    assert.equal(takes.heard(request_id, 1, 1, words, true), 'kept')
    given = false
  }
  return {
    read() {
      const view = takes.view(request_id)
      const phrase = view?.phrases[0]
      if (view) assert.equal(view.hearing, listening)
      return {
        listening, given, phase: phrase?.state ?? 'none', interim: !!phrase?.interim,
        audio: reopen().hear_next() !== null, said: takes.said(request_id) ?? 'pending',
      }
    },
    actions: {
      Listen() {
        listening = true
        given = takes.hear_next()?.whole ?? false
      },
      Start() {
        const result = takes.piece({
          take: request_id, page: 'page:one', phrase: 1, piece: 0, ids: ['shape:x'],
          start_ms: 0, end_ms: 1000, closed: false, audio,
        })
        assert.equal(result, 'kept')
      },
      Stop: () => assert.equal(takes.stop(request_id, 1000), 'kept'),
      Partial: () => assert.equal(takes.heard(request_id, 1, 1, 'guess', false), 'kept'),
      Whole: () => final('complete'),
      Silence: () => final(''),
      Discard() { takes.drop(request_id); given = false },
      Restart() { takes = reopen(); listening = false; given = false },
    },
  }
}

await compare('Chat', chat)
await compare('Speech', speech)
