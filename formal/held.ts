import { strict as assert } from 'node:assert'
import { HeldPeer } from '../src/server/http_held'
import { HttpWork } from '../src/server/http_work'
import { held_heard_read, held_said_encode } from '../src/shared/held'
import { compare, type Machine } from './edges'

// The fixture controls the time the underlying read finishes. It may keep
// running after abort. Each answer carries its ordinal, even on a reused id.
function held(): Machine {
  const work = new HttpWork()
  const signals: AbortSignal[] = []
  const finish: ((response: Response) => void)[] = []
  const told: number[] = []
  const done: number[] = []
  let drained = false
  const wire = (n: number) => n === 3 ? 1 : n
  const socket = {
    send(text: string) {
      const message = held_heard_read(text)
      assert(message && 'answer' in message.head)
      const n = Number(message.body)
      assert.equal(message.head.answer, wire(n))
      assert(!told.includes(n))
      told.push(n)
      return 1
    },
    close() { assert.fail('unexpected refusal') },
    getBufferedAmount: () => 0,
  }
  const peer = new HeldPeer(new Request('https://board.example/api/held'), async (request) => {
    assert.equal(request.method, 'GET')
    const result = work.held_run(() => new Promise<Response>((resolve) => {
      signals.push(request.signal)
      finish.push(resolve)
    }))
    assert(result instanceof Promise)
    return result
  }, (error) => { throw error })
  peer.open(socket)
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
  const actions: Machine['actions'] = {
    Start() {
      const ask = wire(signals.length + 1)
      peer.next(socket, held_said_encode({ ask, path: '/api/follow?since=1' }))
    },
    async Close() {
      peer.close()
      void work.close().then(() => { drained = true })
      await turn()
      const refused = work.held_run(() => assert.fail('accepted after shutdown'))
      assert(refused instanceof Response && refused.status === 503)
    },
    End() { assert(drained) },
  }
  for (const n of [1, 2, 3]) {
    actions['Cancel(' + n + ')'] = () => peer.next(socket, held_said_encode({ gone: wire(n) }))
    actions['Answer(' + n + ')'] = async () => {
      finish[n - 1]!(new Response(String(n)))
      done.push(n)
      await turn()
    }
  }
  return {
    actions,
    read() {
      const cancelled = signals.flatMap((s, i) => s.aborted ? [i + 1] : [])
      const live = signals.flatMap((s, i) => s.aborted || done.includes(i + 1) ? [] : [i + 1])
      return { begun: signals.length, live, done: [...done].sort(), told: [...told].sort(),
        cancelled, closed: work.closed, drained, waiting: peer.asked }
    },
    close() { peer.close() },
  }
}

await compare('Held', held)
