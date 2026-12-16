import { test } from 'bun:test'
import { strict as assert } from 'node:assert'
import {
  HostCore, type HostAction, carried_message, stopped_along_message,
} from '../src/cli/agent_host_core'
import { holding, join, lift, type Gesture } from '../src/client/gesture'
import { HeldReads } from '../src/client/held_fetch'
import { asks_now } from '../src/client/home_asks'
import { asks, titles } from './fixtures/component_data'
import { explore } from './fixtures/transitions'

// The phone presses the second row, then the first goes away. Catch a folded
// or missing row before either component journey waits for an impossible press.
test('Home keeps all three controls distinct and moves the next under the finger', () => {
  const rows = (items: typeof asks) => asks_now(items).check.map((ask) => ask.title)
  assert.deepEqual(rows(asks), titles)
  assert.deepEqual(rows(asks.slice(1)), [titles[1], titles[2]])
})

// A positive number joins the pinch, its negative lifts. Finger 2 returns
// with the same pointer number, possibly while the last finger is draining.
// No fresh primary press here, so even late joins must leave a free canvas free.
test('only fingers still down keep the canvas, and a hold belongs to one press', async () => {
  for (const phase of ['press', 'pan', 'select'] as const) {
    for (const control of [false, true]) {
      const start = control ? phase + ' + game control' : phase
      await explore(start, 105, [[-1], [2, -2, 2, -2], [3, -3]], steps => {
        const press = { pointer: 1 }
        let owner: Gesture<typeof press> = { phase, press }
        assert.equal(holding(owner, press), phase === 'press')
        assert(!holding(owner, { ...press }))
        // A control takes a pointer. Only its touchstart reaches the canvas.
        if (control) {
          owner = join(owner)
          assert.equal(owner.phase, 'pinch')
          assert(!holding(owner, press))
          assert.equal(lift(owner, 4), owner)
        }
        const down = new Set([1])
        for (const step of steps) {
          if (step > 0) {
            if (down.size > 0) down.add(step)
            owner = join(owner, step)
          } else {
            down.delete(-step)
            owner = lift(owner, -step)
            // A second signal for the same lift must pass through unchanged.
            assert.equal(lift(owner, -step), owner)
          }
          assert(!holding(owner, press))
          assert.equal(lift(owner, 99), owner)
          if (down.size === 0) assert.equal(owner.phase, 'free')
          else {
            assert('pointers' in owner)
            assert.deepEqual(owner.pointers, down)
            assert.equal(owner.phase, down.size === 1 ? 'draining' : 'pinch')
          }
        }
        assert.equal(owner.phase, 'free')
      })
    }
  }
})

test('a late read belongs to its visit even when the same board reopens', async () => {
  for (const away of ['B', null]) {
    const sources = [['leave', 'return'], ['reply', 'resume'], ['cancel']]
    await explore('A via ' + (away ?? 'Home'), 30, sources, async steps => {
      const reads = new HeldReads()
      reads.turn('A')
      const path = '/api/whiteboard/chat?session=A&since=3&wait=1'
      const caller = new AbortController()
      const wire = Promise.withResolvers<Response>()
      let signal!: AbortSignal
      const old = reads.read(path, { signal: caller.signal }, (_, init) => {
        signal = init.signal!
        return wire.promise
      }).catch((error: Error) => {
        assert.equal(error.name, 'AbortError')
        return null
      })
      let discarded = false
      const first = new Response(new ReadableStream({ cancel() { discarded = true } }))
      const next = new Response('current')
      let current!: Promise<Response>
      // The wire can resolve before the turn but resume after it. Only a
      // completed handoff may win against cancellation by either owner.
      const end = Math.min(steps.indexOf('leave'), steps.indexOf('cancel'))
      const delivered = steps.indexOf('resume') < end
      for (const [at, step] of steps.entries()) {
        if (step === 'leave') reads.turn(away)
        if (step === 'return') {
          reads.turn('A')
          current = reads.read(path, {}, async () => next)
        }
        if (step === 'cancel') caller.abort()
        if (step === 'reply') wire.resolve(first)
        if (step === 'resume') assert.equal(await old, delivered ? first : null)
        assert.equal(signal.aborted, at >= end && !delivered)
      }
      assert.equal(discarded, !delivered)
      if (delivered) await first.body!.cancel()
      assert.equal(await current, next)
    })
  }
})

// A and B are echoes of the person's requests. A third request, from an
// agent, must wait until both have finished, then get a turn of its own.
type Echo = 'A' | 'B'
type Step = Echo | `stop ${Echo}` | 'result'

function turn(history: Step[]) {
  const group = history.slice(history.lastIndexOf('result') + 1)
  const echoes = group.filter((step): step is Echo => step === 'A' || step === 'B')
  const live = echoes.filter(id => !history.includes(`stop ${id}`))
  return { first: echoes[0], live, interrupted: echoes.length !== live.length }
}

function sent(action: HostAction | undefined): string {
  assert(action?.kind === 'write')
  const message = JSON.parse(action.line)
  assert.equal(message.type, 'user')
  assert.equal(typeof message.uuid, 'string')
  return message.uuid
}

function echo(uuid: string) {
  return { type: 'user', isReplay: true, uuid }
}

function result(result: string) {
  return { type: 'result', subtype: 'success', result }
}

function check_result(actions: HostAction[], before: ReturnType<typeof turn>) {
  assert.equal(actions.length, before.live.length)
  for (const [i, id] of before.live.entries()) {
    const ack = actions[i]
    assert(ack?.kind === 'ack')
    assert.equal(ack.id, id)
    assert.equal(ack.state, before.interrupted ? 'failed' : 'updated')
    const last = id === before.live.at(-1)
    const part = before.interrupted ? 'stopped' : last ? 'answer' : 'carried'
    assert.deepEqual(ack.turn, { id: before.first, part })
    const message = before.interrupted ? stopped_along_message : last ? 'Painted' : carried_message
    assert.equal(ack.message, message)
  }
}

function run_turns(steps: Step[]) {
  let serial = 0
  const host = new HostCore(() => 'wire-' + ++serial)
  const submit = (id: Echo) => {
    const request = { id, state: 'received', text: 'Paint' }
    const actions = host.request(request)
    assert.equal(actions.length, 1)
    assert.deepEqual(host.request(request), [])
    return sent(actions[0])
  }
  const wire = { A: submit('A'), B: submit('B') }
  const other = { id: 'C', asked_by: 'Birch', state: 'received', text: 'Check' }
  assert.deepEqual(host.request(other), [])
  let agent: string | undefined
  const history: Step[] = []
  for (const step of [...steps, 'result'] as const) {
    const before = turn(history)
    history.push(step)
    const after = turn(history)
    if (step === 'result') {
      const actions = host.claude(result('Painted'))
      if (!agent && history.includes('A') && history.includes('B')) agent = sent(actions.pop())
      check_result(actions, before)
    } else {
      const replay = step === 'A' || step === 'B'
      const act = () => replay ? host.claude(echo(wire[step])) : host.stop(step.slice(-1))
      const actions = act()
      assert.deepEqual(act(), [])
      if (after.interrupted && !before.interrupted) {
        assert.equal(actions.length, 1)
        const first = actions[0]
        assert(first?.kind === 'write')
        assert.equal(JSON.parse(first.line).request.subtype, 'interrupt')
      } else if (replay && after.live.includes(step)) {
        assert.deepEqual(actions, [{
          kind: 'ack', id: step, state: 'working', turn: { id: after.first, part: 'active' },
        }])
      } else assert.deepEqual(actions, [])
    }
    const id = after.live.at(-1)
    const progress = host.claude({ type: 'said', text: 'Working' })
    const expected = { kind: 'ack', id, state: 'working', said: 'Working' }
    assert.deepEqual(progress, id === undefined ? [] : [expected])
  }
  assert(agent)
  assert.deepEqual(host.holding(), ['C'])
  assert.deepEqual(host.claude(echo(agent)), [{
    kind: 'ack', id: 'C', state: 'working', turn: { id: 'C', part: 'active' },
  }])
  for (const id of ['A', 'B'] as const) {
    assert.deepEqual(host.claude(echo(wire[id])), [])
    assert.deepEqual(host.stop(id), [])
  }
  assert.deepEqual(host.claude(result('Checked')), [{
    kind: 'ack', id: 'C', state: 'updated', message: 'Checked', turn: { id: 'C', part: 'answer' },
  }])
  assert.deepEqual(host.holding(), [])
  assert(!host.busy())
}

test('echo order and Stop decide who can receive progress, interrupts and answers', async () => {
  const base: Step[][] = [['A'], ['B'], ['result']]
  await explore('no stops', 6, base, run_turns)
  await explore<Step>('stop A', 24, [...base, ['stop A']], run_turns)
  await explore<Step>('stop B', 24, [...base, ['stop B']], run_turns)
  await explore<Step>('stop both', 120, [...base, ['stop A'], ['stop B']], run_turns)
})
