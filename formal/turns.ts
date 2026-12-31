import { strict as assert } from 'node:assert'
import { HostCore, type HostAction, carried_message } from '../src/cli/agent_host_core'
import { compare, type Machine } from './edges'

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const sorted = (values: number[]) => [...values].sort((a, b) => a - b)
const answer = { type: 'result', subtype: 'success', result: 'Painted' }

function turns(): Machine {
  let seq = 0
  const core = new HostCore(() => id(++seq))
  const phase = ['held', 'held']
  const group = [0, 0]
  const stopped: number[] = []
  const result: number[] = []
  const sent = new Map<number, string>()
  let running: number[] = []
  let interrupt = false
  let unrelated = 'held'
  let step = false
  let pausing = false

  function send(i: number) {
    const actions = core.request({
      id: id(i), text: 'Paint', state: 'queued', ...(i === 3 && { asked_by: 'Birch' }),
    })
    if (i !== 3 && ['sent', 'running'].includes(unrelated)) {
      phase[i-1] = 'waiting'
      const [receipt, ...rest] = actions
      assert(receipt?.kind === 'ack' && receipt.message === "Pausing Birch's work for you.")
      paused(rest)
      return
    }
    assert.equal(actions.length, 2)
    handed(actions.slice(1), [i])
  }

  function handed(actions: HostAction[], ids: number[]) {
    assert.equal(actions.length, ids.length)
    for (const [index, action] of actions.entries()) {
      assert(action.kind === 'write')
      const message = JSON.parse(action.line)
      assert.equal(message.type, 'user')
      const i = ids[index]!
      assert(message.message.content[0].text.includes(id(i)))
      sent.set(i, message.uuid)
      if (i === 3) unrelated = 'sent'
      else phase[i-1] = 'sent'
    }
  }

  function paused(actions: HostAction[]) {
    if (actions.length === 0) return
    assert(actions.length === 1 && actions[0]!.kind === 'write')
    assert.equal(JSON.parse(actions[0]!.line).request.subtype, 'interrupt')
    assert(!pausing && !step, 'one pause, between steps')
    pausing = true
  }

  const waiting = () => [1, 2].filter(i => phase[i-1] === 'waiting')

  function effects(actions: HostAction[]) {
    for (const action of actions) {
      if (action.kind === 'write') {
        assert.equal(JSON.parse(action.line).request.subtype, 'interrupt')
        assert(!interrupt, 'one interrupt per turn')
        interrupt = true
      } else {
        assert(action.kind === 'ack' && action.state === 'working')
        assert.deepEqual(action.turn, { id: id(running[0]!), part: 'active' })
      }
    }
  }

  function echo(i: number) {
    const uuid = sent.get(i)
    assert(uuid)
    const actions = core.claude({ type: 'user', isReplay: true, uuid })
    sent.delete(i)
    if (i === 3) {
      unrelated = 'running'
      const [ack, ...rest] = actions
      assert(ack?.kind === 'ack' && ack.state === 'working')
      assert.deepEqual(ack.turn, { id: id(3), part: 'active' })
      paused(rest)
      return
    }
    running.push(i)
    group[i-1] = running[0]!
    phase[i-1] = 'running'
    effects(actions)
  }

  function stop(i: number) {
    effects(core.stop(id(i)))
    if (['held', 'waiting'].includes(phase[i-1]!)) phase[i-1] = 'done'
    stopped.push(i)
  }

  function finish() {
    const actions = core.claude(answer)
    const head = running[0]!
    const asked = interrupt ? running.filter(i => i !== head && !stopped.includes(i)) : []
    const open = running.filter(i => !stopped.includes(i) && !asked.includes(i))
    const acks = actions.slice(0, open.length)
    assert.equal(acks.length, open.length)
    for (const [index, ack] of acks.entries()) {
      assert(ack.kind === 'ack' && ack.id === id(open[index]!))
      assert.equal(ack.state, interrupt ? 'failed' : 'updated')
      const part = interrupt ? 'stopped' : index === open.length - 1 ? 'answer' : 'carried'
      assert.deepEqual(ack.turn, { id: id(running[0]!), part })
      if (!interrupt) {
        const last = index === open.length-1
        assert.equal(ack.message, last ? answer.result : carried_message)
        if (last) result.push(running[0]!)
      }
    }
    for (const i of running) phase[i-1] = 'done'
    for (const i of asked) group[i-1] = 0
    running = []
    interrupt = false
    const next = asked.length > 0 ? asked : unrelated === 'paused' && sent.size === 0 ? [3] : []
    handed(actions.slice(open.length), next)
  }

  return {
    actions: {
      'Send(1)': () => send(1), 'Send(2)': () => send(2),
      'Echo(1)': () => echo(1), 'Echo(2)': () => echo(2),
      'Stop(1)': () => stop(1), 'Stop(2)': () => stop(2),
      Finish: finish,
      'Wait(1)': () => send(1), 'Wait(2)': () => send(2),
      Other: () => send(3),
      OtherEcho: () => echo(3),
      StepBegin() {
        const content = [{ type: 'tool_use', id: 'step', name: 'Bash', input: {} }]
        assert.equal(core.claude({ type: 'assistant', message: { content } }).length, 1)
        step = true
      },
      StepEnd() {
        const content = [{ type: 'tool_result', tool_use_id: 'step', content: '' }]
        step = false
        paused(core.claude({ type: 'user', message: { content } }))
      },
      Late() {
        const [none, again, late] = [core.tick(), core.tick(), core.tick()]
        assert(none.length === 0 && again.length === 0, 'a step has time to end')
        step = false
        paused(late)
      },
      Paused() {
        const [note, ...rest] = core.claude({ type: 'result', subtype: 'error_during_execution' })
        assert(note?.kind === 'ack' && note.id === id(3) && note.state === 'working')
        pausing = false
        unrelated = 'paused'
        const theirs = waiting()
        handed(rest, theirs.length > 0 ? theirs : [3])
      },
      Release() {
        const [last, ...rest] = core.claude(answer)
        assert(last?.kind === 'ack' && last.id === id(3) && last.message === answer.result)
        pausing = false
        unrelated = 'done'
        handed(rest, waiting())
      },
      Next: () => undefined,
    },
    read() {
      const expected = [...sent.keys(), ...running, ...(unrelated === 'running' ? [3] : [])]
      assert.deepEqual(core.in_hand(), expected.map(id))
      return { phase, group, interrupt, count: result.length, unrelated, step, pausing,
        stopped: sorted(stopped), result: sorted(result) }
    },
  }
}

await compare('Turns', turns)
