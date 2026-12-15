import { expect, test } from 'bun:test'
import { sqlite_open } from '../src/runtime/sqlite'
import { journal_sqlite } from '../src/server/approval_journal'
import type { ChatResponse } from '../src/shared/board_chat'
import { initial_member } from '../src/shared/board_member'
import { request_id_pattern } from '../src/shared/whiteboard'
import { reply, service } from './fixtures/service'

type Receipt = { status: 'accepted'; event_id: string; request_id: string }
type Delivery = { events: { id: string; request_id: string }[] }

test('a lost approval receipt survives a cold restart and a later agent answer', () =>
  service(async (board, reopen) => {
    const note = { key: '00000000-0000-7000-8000-000000000001', message: 'First note' }
    const before = await reply(board.say(note))
    expect(journal_sqlite(board.file)).toBe(false)
    const draft = await board.decision('Add a line')
    const decision = { ...draft, edited_text: 'Add a blue line' }
    const accept = () => board.people('draft/decide', decision)

    // Discard the receipt unread. Recover both IDs independently from the agent.
    const lost = await accept()
    expect(lost.status).toBe(200)
    await lost.body!.cancel()
    expect(journal_sqlite(board.file)).toBe(true)
    await reopen()
    expect(await reply(board.people('chat'))).toMatchObject({ drafts: [] })
    const { events } = await reply<Delivery>(board.poll())
    expect(events).toHaveLength(1)
    const { id, request_id } = events[0]!
    expect(request_id).toMatch(request_id_pattern)
    expect(events[0]).toMatchObject({ text: decision.edited_text, guest_name: 'Sam' })
    const receipt = { status: 'accepted', event_id: id, request_id }
    expect(await reply(accept())).toEqual(receipt)
    expect(await reply(board.say(note))).toEqual(before)
    for (const change of [{ edited_text: 'Add red' }, { bundle_hash: 'different' }]) {
      const changed = board.people('draft/decide', { ...decision, ...change })
      expect(await reply(changed, 409)).toMatchObject({ code: 'settled' })
    }

    await reply(board.ack({ event: id, state: 'received' }))
    await reply(board.ack({ event: id, state: 'updated', message: 'Added blue' }))
    await reopen()
    expect(await reply(accept())).toEqual(receipt)
    expect((await reply<Delivery>(board.poll())).events).toEqual([])
    const chat = await reply<ChatResponse>(board.chat())
    expect(chat.items).toHaveLength(1)
    expect(chat.messages).toHaveLength(1)
    expect(chat).toMatchObject({
      answers_count: 2,
      items: [{ id, request_id, state: 'updated', reply: 'Added blue', answer_seq: 2 }],
      messages: [{ text: note.message, answer_seq: 1 }],
    })
  }))

test('a busy SQLite journal leaves the draft pending and competing retries commit once', () =>
  service(async (board, reopen) => {
    const prior = await board.decision('Draw a path')
    const first = await reply<Receipt>(board.people('draft/decide', prior))
    expect(journal_sqlite(board.file)).toBe(true)
    const next = await board.decision('Add a turn')
    const accept = () => board.people('draft/decide', next)
    const before = await reply(board.chat())
    const writer = sqlite_open(board.file)
    try {
      // Another SQLite writer holds the reservation until the failed request returns.
      writer.exec('BEGIN IMMEDIATE')
      expect(await reply(accept(), 503)).toMatchObject({ code: 'storage_failure' })
      expect(await reply(board.chat())).toEqual(before)
      expect(await reply(board.people('chat'))).toMatchObject({
        drafts: [
          { id: prior.draft_id, state: 'accepted' },
          { id: next.draft_id, state: 'pending' },
        ],
      })
    } finally {
      writer.close()
    }

    const [saved, retried] = await Promise.all([reply<Receipt>(accept()), reply(accept())])
    expect(saved.status).toBe('accepted')
    expect(retried).toEqual(saved)
    expect(saved.request_id).not.toBe(first.request_id)
    await reopen()
    expect(await reply(board.people('draft/decide', prior))).toEqual(first)
    expect(await reply(accept())).toEqual(saved)
    const { events } = await reply<Delivery>(board.poll())
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      id: first.event_id, request_id: first.request_id, text: 'Draw a path',
    })
    expect(events[1]).toMatchObject({
      id: saved.event_id, request_id: saved.request_id, text: 'Add a turn',
    })
  }))

test('a revoked guest or agent cannot reuse an approval or answer on a reopened board', () =>
  service(async (board, reopen) => {
    const draft = await board.decision('Label the route')
    const denied = () => board.as_guest('draft/decide', draft)
    expect(await reply(denied(), 403)).toMatchObject({ code: 'guest_forbidden' })
    const accept = () => board.people('draft/decide', draft)
    const receipt = await reply<Receipt>(accept())
    const event = receipt.event_id
    await reply(board.kick())
    expect(await reply(denied(), 401)).toMatchObject({ code: 'guest_ended' })
    expect(await reply(board.poll())).toMatchObject({ events: [{ id: event }] })
    await reply(board.ack({ event, state: 'received' }))
    const list = board.members({ action: 'list' })
    const { revision } = await reply<{ revision: string }>(list)
    await reply(board.members({ action: 'revoke', member: initial_member.id, revision }))
    expect(await reply(board.poll(), 403)).toMatchObject({ code: 'not_authorized' })
    await reopen()
    expect(await reply(denied(), 401)).toMatchObject({ code: 'guest_ended' })
    const answer = board.ack({ event, state: 'updated', message: 'Forged answer' })
    expect(await reply(answer, 403)).toMatchObject({ code: 'not_authorized' })
    expect(await reply(accept())).toEqual(receipt)
    const chat = await reply<ChatResponse>(board.chat())
    expect(chat.answers_count).toBe(0)
    expect(chat.items).toHaveLength(1)
    expect(chat.items?.[0]).toMatchObject({
      id: event, request_id: receipt.request_id, state: 'failed', reply: null,
    })
  }))
