// Feed every reachable edge through HostCore's ordinary wire protocol. Observe
// a turn through its replay, interrupt and final acknowledgements, with no clock.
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

  function send(i: number) {
    const actions = core.request({
      id: id(i), text: 'Paint', state: 'queued', ...(i === 3 && { asked_by: 'Birch' }),
    })
    const write = actions.find(a => a.kind === 'write')
    assert(write)
    const message = JSON.parse(write.line)
    assert.equal(message.type, 'user')
    sent.set(i, message.uuid)
    if (i !== 3) phase[i-1] = 'sent'
  }

  function effects(actions: HostAction[]) {
    for (const action of actions) {
      if (action.kind === 'write') {
        assert.equal(JSON.parse(action.line).request.subtype, 'interrupt')
        assert(!interrupt, 'one interrupt per turn')
        interrupt = true
      } else {
        assert(action.kind === 'ack' && action.state === 'working')
        const first = unrelated === 'running' ? 3 : running[0]!
        assert.deepEqual(action.turn, { id: id(first), part: 'active' })
      }
    }
  }

  function echo(i: number) {
    const uuid = sent.get(i)
    assert(uuid)
    const actions = core.claude({ type: 'user', isReplay: true, uuid })
    sent.delete(i)
    if (i === 3) unrelated = 'running'
    else {
      running.push(i)
      group[i-1] = running[0]!
      phase[i-1] = 'running'
    }
    effects(actions)
  }

  function stop(i: number) {
    effects(core.stop(id(i)))
    if (phase[i-1] === 'held') phase[i-1] = 'done'
    stopped.push(i)
  }

  function finish() {
    const acks = core.claude(answer)
    const open = running.filter(i => !stopped.includes(i))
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
    running = []
    interrupt = false
  }

  return {
    actions: {
      'Send(1)': () => send(1), 'Send(2)': () => send(2),
      'Echo(1)': () => echo(1), 'Echo(2)': () => echo(2),
      'Stop(1)': () => stop(1), 'Stop(2)': () => stop(2),
      Finish: finish,
      Other() { send(3); echo(3) },
      Release() {
        const [last] = core.claude(answer)
        assert(last?.kind === 'ack' && last.id === id(3) && last.message === answer.result)
        unrelated = 'done'
      },
      Next: () => undefined,
    },
    read() {
      const expected = [...sent.keys(), ...running, ...(unrelated === 'running' ? [3] : [])]
      assert.deepEqual(core.in_hand(), expected.map(id))
      return { phase, group, interrupt, count: result.length, unrelated,
        stopped: sorted(stopped), result: sorted(result) }
    },
  }
}

await compare('Turns', turns)
