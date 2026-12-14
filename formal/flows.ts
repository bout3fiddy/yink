// Safety alone also passes if Send is never enabled. Inspect the graph in
// reverse to require a path to completion from EVERY recoverable state.
// This is possibility under cooperative inputs. It promises no deadline.
import { strict as assert } from 'node:assert'
import { graph } from './edges'

for (const mode of ['Workspace', 'selection', 'voice']) {
  const { paths, states, outgoing } = await graph(mode)
  const incoming = new Map<string, Set<string>>()
  const goals = new Set<string>()
  const recoverable = new Set<string>()
  for (const [id, state] of states) {
    const { job, scene, checked, stage, revision, pending, place, link } = state
    const terminal = ['gone', 'dismissed', 'interrupted'].includes(String(job))
    if (terminal || scene === 'newInk') continue
    recoverable.add(id)
    if (checked && stage === revision && !pending && place === 'home' && link === 'online') {
      goals.add(id)
    }
    for (const { to } of outgoing.get(id)!) {
      if (!incoming.has(to)) incoming.set(to, new Set())
      incoming.get(to)!.add(id)
    }
  }
  assert(goals.size > 0)
  for (const id of goals) for (const from of incoming.get(id) ?? []) goals.add(from)
  for (const id of recoverable) {
    assert(goals.has(id), mode + ' stranded ' + JSON.stringify(states.get(id)))
  }

  // Demand complete traces, including a lost receipt while on the other
  // board, the return home, Undo and a final stage update.
  function trace(steps: string) {
    let ids = [...paths.keys()]
    for (const step of steps.split(' ')) {
      const [name, key, value] = step.split(':')
      ids = [...new Set(ids.flatMap((id) => outgoing.get(id)!.flatMap(({ action, to }) => {
        if (action !== name || (key && String(states.get(to)![key]) !== value)) return []
        return [to]
      })))]
      assert(ids.length, mode + ' cannot reach ' + step + ' in ' + steps)
    }
  }
  const prepare = 'Connect Navigate:place:A Draw Prepare' + (mode === 'voice' ? ' StopRecording' : '')
  const send = prepare + ' Send Disconnect Connect Navigate:place:B Deliver:pending:true' +
    ' Deliver:pending:false Navigate:place:A'
  const queue = send + (mode === 'Workspace' ? ' Decide:job:queued' : '')
  const propose = queue + ' Take Propose'
  trace(propose + ' Apply Answer Navigate:place:home Check Navigate:place:A Undo LiveUpdate')
  trace(propose + ' Edit Interrupt')
  trace(prepare + ' Send Navigate:place:home Delete')
  if (mode === 'Workspace') trace(send + ' Decide:job:dismissed')
  console.log(mode, 'can finish from all', recoverable.size, 'recoverable states')
}
