import { expect, test } from 'bun:test'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { SimulatedCrash } from '../simulation/simulated_disk'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'

const key = 'a'.repeat(64)
const id = '1'.repeat(36)
const question = { key: '2'.repeat(36), text: 'Which?', choices: ['Left', 'Right'] }
const sibling = '3'.repeat(36)
const hash = 'a'.repeat(16)

function fixture(removing: boolean) {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = registry.link('first')
  if (link.kind !== 'created') throw Error(link.kind)
  const session = link.session.id
  const joined = removing ? registry.change_members(key, session, 'Second') : null
  if (typeof joined === 'string') throw Error(joined)
  const member = joined?.member ?? undefined
  expect(!!member).toBe(removing)
  const room = registry.board(session)
  if (room.kind !== 'board') throw Error(room.kind)
  const journal = room.board.events
  journal.queue('sketch_notify', hash, 0, id)
  journal.queue('sketch_notify', hash, 1, sibling)
  expect(journal.stream_next(new Set(), member)?.id).toBe(id)

  function interrupt() {
    if (member) {
      const revision = registry.membership_revision(key, session)
      return registry.change_members(key, session, null, member.id, revision)
    } else {
      const plan = registry.inspect_deliveries(key, session, 'next')!.public
      return registry.attach(key, session, 'next', { ...plan, interrupt: plan.recovery })
    }
  }
  return { env, registry, session, lane: member?.id, board: room.board, interrupt }
}

const phases = ['exposed', 'received', 'working', 'draft'] as const
const questions = ['none', 'pending', 'chosen'] as const

for (const action of ['handoff', 'remove'] as const) {
  for (const phase of phases) {
    for (const ask of questions) {
      if (phase === 'exposed' && ask !== 'none') continue

      test(`${action} / ${phase} / ${ask} survives restart`, () => {
        const { registry, env, session, lane, board, interrupt } = fixture(action === 'remove')
        const journal = board.events
        if (phase !== 'exposed') {
          expect(board.event_ack(id, 'received', undefined, lane)).toMatchObject({
            state: 'received',
          })
        }
        if (phase === 'working' || phase === 'draft') {
          const draft = phase === 'draft' ? 'Partial' : undefined
          const ack = board.event_ack(id, 'working', 'Drawing', lane, draft)
          expect(ack).toMatchObject({ state: 'working', ...(draft && { draft }) })
        }
        if (ask !== 'none') {
          const asked = journal.question(id, lane ?? 'initial', question)
          expect(asked).toMatchObject({ question })
          if (ask === 'chosen') expect(journal.choose(id, question.key, 1)).toMatchObject({
            question: { chosen: 1 },
          })
        }
        const [before, untouched] = journal.chat().events
        const check = (current: BoardRegistry) => {
          const room = current.board(session)
          if (room.kind !== 'board') throw Error(room.kind)
          const { events, answers_count } = room.board.events.chat()
          expect(events[0]).toMatchObject({ id, state: 'failed', interrupted: true })
          expect(events[0]?.claim).toEqual(before?.claim)
          expect(events[0]?.message).toBeUndefined()
          expect(events[0]?.draft).toBeUndefined()
          expect(events[0]?.question).toBeUndefined()
          expect(events[0]?.steps).toEqual(before?.steps)
          expect(events[1]).toEqual(untouched)
          expect(answers_count).toBe(0)
          expect(room.board.events.choose(id, question.key, 0)).toBe('missing')
          expect(room.board.event_ack(id, 'updated', 'late', lane)).toBe('transition')
        }

        expect(interrupt()).toEqual(lane ? { member: null } : 'attached')
        check(registry)
        registry.destroy()
        const restored = BoardRegistry.open(env)
        expect(lane ? restored.member_owner(session, lane) : restored.owner(session))
          .toBe(lane ? null : 'next')
        check(restored)
        // The next write folds in a handoff. A second restart must preserve it.
        const reopened = restored.board(session)
        if (reopened.kind !== 'board') throw Error(reopened.kind)
        reopened.board.events.check(id, true, 10)
        restored.destroy()
        const saved = BoardRegistry.open(env)
        check(saved)
        saved.destroy()
      })
    }
  }

  test(`${action} replay after a crash between registry and journal writes`, () => {
    const { registry, env, session, lane, board, interrupt } = fixture(action === 'remove')
    board.event_ack(id, 'received', undefined, lane)
    board.event_ack(id, 'working', undefined, lane, 'Partial')
    board.events.question(id, lane ?? 'initial', question)
    env.disk.on_write = () => { throw new SimulatedCrash() }
    expect(interrupt).toThrow()
    env.disk.on_write = () => {}
    registry.destroy()
    const restored = BoardRegistry.open(env)
    const room = restored.board(session)
    if (room.kind !== 'board') throw Error(room.kind)
    const [ended, untouched] = room.board.events.chat().events
    expect(ended).toMatchObject({ id, state: 'failed', interrupted: true })
    expect(ended?.draft).toBeUndefined()
    expect(ended?.question).toBeUndefined()
    expect(untouched).toMatchObject({ id: sibling, unpolled: true })
    restored.destroy()
  })
}
