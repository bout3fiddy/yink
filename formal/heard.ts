import { strict as assert } from 'node:assert'
import {
  agent_wait_ticks, HostCore, let_in_note, paused_note, type HostAction,
} from '../src/cli/agent_host_core'
import { compare, type Machine } from './edges'

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const build = 3
const question = 4
const answer = { type: 'result', subtype: 'success', result: 'Painted' }
const cut_off = { type: 'result', subtype: 'error_during_execution' }

function heard(): Machine {
  let seq = 0
  const core = new HostCore(() => id(++seq))
  const agent = ['none', 'none']
  let work = 'running'
  let person = 'none'
  let step = false
  let pausing = false

  const lines = (actions: HostAction[]) =>
    actions.flatMap((one) => (one.kind === 'write' ? [JSON.parse(one.line)] : []))
  const waiting = (one: string) => one === 'waiting' || one === 'due'

  function paused(actions: HostAction[]) {
    const [pause, ...more] = lines(actions)
    if (pause === undefined) return
    assert.equal(pause.request.subtype, 'interrupt')
    assert(!pausing && !step && more.length === 0, 'one pause, between steps')
    pausing = true
    if (person === 'held') return
    for (const [index, one] of agent.entries()) if (waiting(one)) agent[index] = 'let'
  }

  function anew() {
    for (const [index, one] of agent.entries()) if (one === 'due') agent[index] = 'waiting'
  }

  function handed(actions: HostAction[], steers = false) {
    if (!steers && lines(actions).length > 0) anew()
    for (const line of lines(actions)) {
      const text: string = line.message.content[0].text
      const n = [1, 2, build, question].find((one) => text.includes(id(one)))
      assert(n !== undefined, 'a handed message names its request')
      if (n === build) {
        assert(text.includes(paused_note), 'the work is told it was paused')
        work = 'running'
      } else if (n === question) {
        if (text.includes(paused_note)) assert.equal(person, 'answered')
        else person = 'open'
        for (const [index, one] of agent.entries()) if (one === 'let') agent[index] = 'waiting'
      } else {
        assert.equal(text.includes(let_in_note), agent[n - 1] === 'let')
        agent[n - 1] = 'heard'
      }
      paused(core.claude({ type: 'user', isReplay: true, uuid: line.uuid }))
    }
  }

  function ask(i: number) {
    agent[i - 1] = 'waiting'
    paused(core.request({ id: id(i), text: 'Look', state: 'queued', asked_by: `Birch${i}` }))
  }

  const [first] = lines(core.request({ id: id(build), text: 'Build', state: 'queued' }))
  core.claude({ type: 'user', isReplay: true, uuid: first.uuid })

  return {
    actions: {
      'Ask(1)': () => ask(1), 'Ask(2)': () => ask(2),
      Age() {
        for (const [index, one] of agent.entries()) if (one === 'waiting') agent[index] = 'due'
        const actions: HostAction[] = []
        for (let n = 0; n < agent_wait_ticks; n++) actions.push(...core.tick())
        paused(actions)
      },
      Tick: () => paused(core.tick()),
      StepBegin() {
        const content = [{ type: 'tool_use', id: 'step', name: 'Bash', input: {} }]
        core.claude({ type: 'assistant', message: { content } })
        step = true
      },
      StepEnd() {
        const content = [{ type: 'tool_result', tool_use_id: 'step', content: '' }]
        step = false
        paused(core.claude({ type: 'user', message: { content } }))
      },
      Write() {
        const steers = work === 'running' && !pausing
        person = steers ? 'open' : 'held'
        const actions = core.request({ id: id(question), text: 'Why?', state: 'queued' })
        if (steers) handed(actions, true)
        else paused(actions)
      },
      Word() {
        core.claude({ type: 'said', text: 'Because.' })
        person = 'answered'
      },
      Paused() {
        const actions = core.claude(cut_off)
        pausing = false
        const running = agent.indexOf('heard')
        if (running >= 0) agent[running] = 'waiting'
        else work = 'aside'
        handed(actions)
      },
      Heed() {
        agent[agent.indexOf('heard')] = 'done'
        handed(core.claude(answer))
      },
      Finish() {
        const actions = core.claude(answer)
        pausing = false
        work = 'done'
        if (person === 'open') person = 'answered'
        handed(actions)
      },
      Next: () => undefined,
    },
    read: () => ({ work, step, pausing, person, agent }),
  }
}

await compare('Heard', heard)
