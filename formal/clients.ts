import { strict as assert } from 'node:assert'
import {
  flow_answered, flow_ask, flow_create, flow_dequeue, flow_edited, flow_marker, flow_tap,
  flow_timed_out, type Local, type Result,
} from '../src/client/native_history_flow'
import { Guests, type KnockStarted } from '../src/server/guests'
import { guest_ttl_ms, invite_ttl_ms } from '../src/shared/multiplayer'
import { BoardRegistry } from '../src/server/board_registry'
import { todos_route } from '../src/server/http_todos'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { VirtualTime } from '../src/simulation/virtual_time'
import { todo_skip_mute_ms } from '../src/shared/todos'
import { compare, type Machine } from './edges'

const board = 'default'
const other = '1'.repeat(16)

function history(): Machine {
  const local: Local = {
    counts: () => ({ undos: 0, redos: 0 }), depth: () => 0, open_ink: () => null,
  }
  let flow = flow_marker(flow_create(0), { sequence: 1, reverts: null }, () => null, local).flow
  let timer = false
  let request = false
  let settled = false
  let started = false
  function apply(result: Result) {
    flow = result.flow
    for (const effect of result.effects) {
      if (effect.kind === 'timer') {
        assert.notEqual(timer, effect.on)
        timer = effect.on
      }
      if (effect.kind === 'request') {
        assert(!request && effect.sequence === 1 && effect.seen === 1)
        request = true
      }
      if (effect.kind === 'trace' && effect.event === 'settled') {
        assert(!settled)
        settled = true
      }
    }
  }
  const reply = (ok: boolean) => {
    assert(request)
    request = false
    apply(flow_answered(flow, ok ? { kind: 'reverted', sequence: 2 }
      : { kind: 'failed', message: 'lost' }, local))
  }
  const marker = (reverts: number | null) => {
    const sequence = flow.timeline.seen + 1
    apply(flow_marker(flow, { sequence, reverts }, () => null, local))
  }
  return {
    read() {
      const p = flow.phase
      const phase = !started ? 'ready' : p.kind === 'asking' && p.taken ? 'taken' : p.kind
      const edited = 'flight' in p && p.flight.edited
      return { phase, taps: flow.queued.length, timer, request, edited, settled }
    },
    actions: {
      Ask() { started = true; apply(flow_ask(flow, 'undo', local)) },
      Tap() {
        const tap = flow_tap(flow, 'redo', local)
        assert(!tap.admitted)
        apply(tap.result)
      },
      Draw: () => apply(flow_edited(flow, false, local)),
      Drain: () => apply(flow_dequeue(flow, local)!.result),
      Marker: () => marker(1),
      Foreign: () => marker(null),
      Reply: () => reply(true),
      Fail: () => reply(false),
      Timeout: () => apply(flow_timed_out(flow, local)),
    },
  }
}

function admission(): Machine {
  const time = new VirtualTime()
  let guests = new Guests(time)
  let ticket: KnockStarted | undefined
  let token: string | null = null
  let id = ''
  let revoked = false
  let delivered = 0
  const { code } = guests.invite_create(board)
  guests.on_revoke((who) => { assert.equal(who, id); revoked = true })
  function poll() {
    return ticket ? guests.knock_poll(ticket.id, ticket.secret) : null
  }
  return {
    read() {
      const active = guests.list(board).length === 1
      const invite = guests.invite_board(code) === board
      const usable = guests.authenticate(token)?.board === board
      // Never consume an unclaimed token while observing the state.
      const approved = active && !token && time.elapsed_ms() < invite_ttl_ms
      const knock = approved ? 'approved' : poll()?.state ?? 'none'
      return { active, invite, usable, knock, revoked, delivered }
    },
    actions: {
      Knock() {
        const found = guests.knock(code, 'Sam', [], null)
        assert(typeof found === 'object')
        ticket = found
        assert.equal(guests.knock(code, 'Lee', [], null), 'invalid_code')
      },
      Admit() {
        const granted = guests.admit(board, ticket!.id)
        assert(typeof granted === 'object')
        id = granted.id
      },
      Deny: () => assert(guests.deny(board, ticket!.id)),
      Poll() {
        const answer = poll()
        if (answer?.state === 'admitted') {
          token = answer.token
          delivered++
        }
      },
      Kick: () => assert(guests.kick(board, id)),
      Elsewhere() {
        assert.equal(guests.admit(other, ticket?.id), 'missing')
        assert(!guests.kick(other, id))
        assert.equal(guests.end_board(other), 0)
      },
      Age() {
        time.advance(Math.max(0, invite_ttl_ms - time.elapsed_ms()))
        guests.sweep()
      },
      Expire() { time.advance(guest_ttl_ms); guests.sweep() },
      End: () => guests.end_board(board),
      Restart() {
        revoked ||= guests.list(board).length > 0
        guests = new Guests(time)
      },
    },
  }
}

function tasks(): Machine {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const store = registry.todos
  let now = 1
  let count = 0
  let turn_seq = 0
  let last_turn: string | null = null
  let rewritten = false
  let turn_reused = false
  let done_next = true
  const ev_add = 'aaaaaaaa-0000-0000-0000-000000000001'
  const item = () =>
    store.read(now).items.find((entry) => entry.board === board && entry.key === 'one')!
  function suggest(target: string) {
    const id = '00000000-0000-0000-0000-' + String(++count).padStart(12, '0')
    const event =
      target === board
        ? 'bbbbbbbb-0000-0000-0000-' + String(++turn_seq).padStart(12, '0')
        : undefined
    const result = store.suggest(
      { id, title: 'work', board: target, who: 'Sage', key: 'one', event },
      now,
    )
    assert(result.ok && !result.deduped)
    if (event !== undefined) last_turn = event
  }
  return {
    close: () => registry.destroy(),
    read() {
      const live = !!registry.find(board)
      const state = store.read(now)
      const status = (id: string) =>
        state.items.find((one) => one.board === id && one.key === 'one')?.status ?? 'none'
      const skipped = Object.keys(state.skipped_keys).length > 0
      const adds = state.added_events?.[`${board}:${ev_add}`] ?? 0
      const open_adds = state.items.filter(
        (one) => one.board === board && one.event === ev_add && one.status === 'open',
      ).length
      const turn_used =
        last_turn !== null && state.suggested_events?.includes(`${board}:${last_turn}`) === true
      return {
        live,
        a: status(board),
        b: status(other),
        muted: state.muted_boards.includes(board),
        skipped,
        rewritten,
        adds,
        open_adds,
        turn_used,
        turn_reused,
      }
    },
    actions: {
      SuggestA: () => suggest(board),
      SuggestOpen() {
        const before = item()
        const id = '00000000-0000-0000-0000-' + String(++count).padStart(12, '0')
        const result = store.suggest(
          { id, title: 'rewrite', note: 'agent', board, who: 'Sage', key: 'one' },
          now,
        )
        assert(result.ok && result.deduped && !result.changed)
        const matches = store
          .read(now)
          .items.filter((entry) => entry.board === board && entry.key === 'one')
        assert.equal(matches.length, 1)
        if (matches[0]!.title !== before.title || matches[0]!.note !== before.note) rewritten = true
      },
      SuggestSameTurn() {
        assert(last_turn !== null)
        const id = '00000000-0000-0000-0000-' + String(++count).padStart(12, '0')
        const result = store.suggest(
          { id, title: 'repeat', board, who: 'Sage', key: 'one', event: last_turn },
          now,
        )
        if (result.ok) turn_reused = true
        else assert.equal(result.code, 'turn_limit')
      },
      SuggestB: () => suggest(other),
      Skip: () => assert(store.skip(item().id, now).ok),
      Keep: () => assert(store.keep(item().id, now).ok),
      Done: () => assert(store.update({ id: item().id, status: 'done' }, now).ok),
      Reopen: () => assert(store.update({ id: item().id, status: 'open' }, now).ok),
      AddA() {
        const id = '00000000-0000-0000-0000-' + String(++count).padStart(12, '0')
        const result = store.add({ id, title: 'asked', board, who: 'Sage', event: ev_add }, now)
        assert(result.ok)
      },
      CompleteAdd() {
        const open = store
          .read(now)
          .items.find((one) => one.board === board && one.event === ev_add && one.status === 'open')!
        if (done_next) assert(store.update({ id: open.id, status: 'done' }, now).ok)
        else assert(store.delete(open.id, now).ok)
        done_next = !done_next
        const state = store.read(now)
        if (registry.find(board) && (state.added_events?.[`${board}:${ev_add}`] ?? 0) >= 2) {
          const id = '00000000-0000-0000-0000-' + String(++count).padStart(12, '0')
          const refused = store.add({ id, title: 'extra', board, who: 'Sage', event: ev_add }, now)
          assert(!refused.ok && refused.code === 'turn_limit')
        }
      },
      Mute: () => store.mute_board(board, !store.read(now).muted_boards.includes(board), now),
      DeleteBoard: () => assert.equal(registry.remove(board), 'removed'),
      async Late() {
        const url = new URL('http://localhost/api/todos')
        const body = JSON.stringify({ action: 'mute_board', board, muted: true })
        const headers = { 'content-type': 'application/json', 'content-length': String(body.length) }
        const request = new Request(url, { method: 'POST', headers, body })
        assert.equal((await todos_route(request, url, { registry })).status, 404)
      },
      Expire() { now += todo_skip_mute_ms + 1 },
    },
  }
}

await compare('History', history)
await compare('Admission', admission)
await compare('Tasks', tasks)
