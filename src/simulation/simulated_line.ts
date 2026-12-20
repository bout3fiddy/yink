// Deterministic simulation of PageLine stream saturation, FIFO waiter handoff, post-wake
// cancellations, burst completions, Blob WebSocket ordering, and abrupt line shutdown.
// Drives the real PageLine and RelayClientCore from one seed on a virtual clock.

import { PageLine } from '../client/direct_line'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { assert } from '../shared/assert'
import {
  PartsJoiner,
  line_pong,
  line_silent_ms_max,
  line_word,
  parts_cut,
} from '../shared/line_parts'
import { streams_max } from '../shared/relay_frames'
import type { Prng } from './prng'
import { microtasks_drain, VirtualTime } from './virtual_time'

const origin = 'https://handshake.example'
const empty = new Uint8Array(0)

type Arrived = { readonly id: number; readonly path: string }
type LiveRec = { readonly id: number; readonly heard: string[] }

class SimLine {
  readonly time = new VirtualTime()
  readonly computer = new RelayClientCore()
  readonly arrived: Arrived[] = []
  readonly lives: LiveRec[] = []
  readonly dropped: string[] = []
  readonly line: PageLine
  on_request: (one: Arrived) => void = () => undefined
  private readonly from_page = new PartsJoiner()
  private readonly held: Uint8Array[] = []
  private readonly crossing: (() => void)[] = []
  private holding = false
  private draining = false

  constructor() {
    this.line = new PageLine({
      send: (part) => this.from_line(part),
      drop: (reason) => this.dropped.push(reason),
      now_ms: () => this.time.now_ms(),
    })
  }

  hold(): void {
    this.holding = true
  }

  release(): void {
    this.holding = false
    for (const part of this.held.splice(0)) this.cross(() => this.line.heard(part))
  }

  respond(
    id: number,
    status = 204,
    headers: [string, string][] = [],
    body: Uint8Array = empty,
  ): void {
    this.act(this.computer.local_head(id, status, headers))
    if (body.length > 0) this.act(this.computer.local_piece(id, body))
    this.act(this.computer.local_end(id))
  }

  send_head_piece(id: number, body: Uint8Array): void {
    this.act(this.computer.local_head(id, 200, []))
    this.act(this.computer.local_piece(id, body))
  }

  async flush(): Promise<void> {
    for (let i = 0; i < 16; i += 1) await microtasks_drain()
  }

  private cross(arrive: () => void): void {
    this.crossing.push(arrive)
    if (this.draining) return
    this.draining = true
    queueMicrotask(() => {
      for (let next = this.crossing.shift(); next !== undefined; next = this.crossing.shift()) {
        next()
      }
      this.draining = false
    })
  }

  private from_line(part: Uint8Array): void {
    if (line_word(part) === 'ping') return this.to_page(line_pong)
    const sent = part.slice()
    this.cross(() => {
      const whole = this.from_page.take(sent)
      if (whole instanceof Uint8Array) this.act(this.computer.from_handshake(whole))
      else assert(whole === null, `simulated line broke framing: ${whole?.refused ?? ''}`)
    })
  }

  private to_page(part: Uint8Array): void {
    if (this.holding) this.held.push(part)
    else this.cross(() => this.line.heard(part))
  }

  private act(actions: ClientAction[]): void {
    for (const a of actions) {
      if (a.kind === 'handshake') {
        for (const part of parts_cut(a.bytes)) this.to_page(part)
      } else if (a.kind === 'fetch') {
        this.arrived.push({ id: a.id, path: a.path })
      } else if (a.kind === 'fetch_done') {
        const one = this.arrived.find((item) => item.id === a.id)
        if (one !== undefined) this.on_request(one)
      } else if (a.kind === 'ws_open') {
        this.lives.push({ id: a.id, heard: [] })
        this.act(this.computer.ws_opened(a.id, null))
      } else if (a.kind === 'ws_send') {
        const live = this.lives.find((one) => one.id === a.id)
        const text = typeof a.data === 'string' ? a.data : new TextDecoder().decode(a.data)
        live?.heard.push(text)
      }
    }
  }
}

function tracked(asked: Promise<Response>): { readonly result: () => string } {
  let state = 'pending'
  void asked.then(
    (r) => { state = `status:${r.status}` },
    (e: Error) => { state = e.name },
  )
  return { result: () => state }
}

async function saturate(sim: SimLine, prefix: string): Promise<number[]> {
  sim.on_request = () => undefined
  const start = sim.arrived.length
  const need = streams_max - sim.line.streams_open
  for (let i = 0; i < need; i += 1) {
    void sim.line.fetch(new Request(`${origin}/api/${prefix}-${i}`)).catch(() => null)
  }
  await sim.flush()
  assert(sim.line.streams_open === streams_max, 'line fills to streams_max')
  return sim.arrived.slice(start).map((one) => one.id)
}

async function cancel_handoff_check(prng: Prng, trace: (event: string) => void): Promise<void> {
  const sim = new SimLine()
  try {
    const ids = await saturate(sim, 'cancel')
    const cancels = prng.between(2, 3)
    const ctrls = Array.from({ length: cancels }, () => new AbortController())
    const dropped = ctrls.map((c, i) =>
      tracked(sim.line.fetch(new Request(`${origin}/api/drop-${i}`, { signal: c.signal }))),
    )
    const pre = new AbortController()
    const pre_drop = tracked(
      sim.line.fetch(new Request(`${origin}/api/pre-drop`, { signal: pre.signal })),
    )
    const survivor = tracked(sim.line.fetch(new Request(`${origin}/api/survivor`)))
    await sim.flush()

    pre.abort()
    const victim = ids[prng.below(ids.length)]!
    trace(`line cancel ${cancels} victim=${victim}`)
    sim.on_request = (one) => sim.respond(one.id)
    sim.respond(victim)
    queueMicrotask(() => {
      ctrls[0]!.abort()
      for (let i = 1; i < ctrls.length; i += 1) {
        const ctrl = ctrls[i]!
        queueMicrotask(() => ctrl.abort())
      }
    })
    await sim.flush()

    for (const one of dropped) assert(one.result() === 'AbortError', 'woken waiter aborted')
    assert(pre_drop.result() === 'AbortError', 'pre-aborted queued waiter aborted')
    assert(survivor.result() === 'status:204', `vacancy handoff stalled: ${survivor.result()}`)
    assert(
      sim.arrived.some((one) => one.path === '/api/survivor'),
      'survivor reached computer after cancelled handoff',
    )
  } finally {
    sim.line.end()
    await sim.flush()
  }
}

async function fifo_burst_check(prng: Prng, trace: (event: string) => void): Promise<void> {
  const sim = new SimLine()
  try {
    const ids = await saturate(sim, 'fifo')
    const count = prng.between(2, 3)
    const waiters = Array.from({ length: count }, (_, i) =>
      tracked(sim.line.fetch(new Request(`${origin}/api/w-${i}`))),
    )
    await sim.flush()

    const base = sim.arrived.length
    const extra_frame = prng.chance(0.5)
    trace(`line fifo count=${count} piece=${extra_frame ? 1 : 0}`)
    sim.on_request = (one) => sim.respond(one.id)
    sim.hold()
    sim.respond(ids[0]!)
    if (extra_frame) sim.send_head_piece(ids[1]!, new Uint8Array([1, 2, 3]))
    sim.respond(ids[2]!)
    let late_state = 'pending'
    queueMicrotask(() => {
      queueMicrotask(() => {
        void sim.line.fetch(new Request(`${origin}/api/late`)).then(
          (r) => { late_state = `status:${r.status}` },
          (e: Error) => { late_state = e.name },
        )
      })
    })
    sim.release()
    await sim.flush()

    for (const one of waiters) assert(one.result() === 'status:204', 'queued waiter completed')
    assert(late_state === 'status:204', `late request failed: ${late_state}`)
    const expected = [...Array.from({ length: count }, (_, i) => `/api/w-${i}`), '/api/late']
    const got = sim.arrived.slice(base).map((one) => one.path)
    assert(JSON.stringify(got) === JSON.stringify(expected), `FIFO order broke: ${got.join(',')}`)
  } finally {
    sim.line.end()
    await sim.flush()
  }
}

async function solo_fifo_check(): Promise<void> {
  const sim = new SimLine()
  try {
    const ids = await saturate(sim, 'solo')
    const solo = tracked(sim.line.fetch(new Request(`${origin}/api/solo`)))
    await sim.flush()
    const base = sim.arrived.length
    sim.on_request = (one) => sim.respond(one.id)
    sim.hold()
    sim.respond(ids[0]!)
    sim.respond(ids[1]!)
    let behind_state = 'pending'
    queueMicrotask(() => {
      queueMicrotask(() => {
        void sim.line.fetch(new Request(`${origin}/api/behind`)).then(
          (r) => { behind_state = `status:${r.status}` },
          (e: Error) => { behind_state = e.name },
        )
      })
    })
    sim.release()
    await sim.flush()
    assert(solo.result() === 'status:204' && behind_state === 'status:204', 'solo burst settled')
    const got = sim.arrived.slice(base).map((one) => one.path)
    assert(
      JSON.stringify(got) === JSON.stringify(['/api/solo', '/api/behind']),
      `solo FIFO broke: ${got.join(',')}`,
    )
  } finally {
    sim.line.end()
    await sim.flush()
  }
}

async function socket_and_shutdown_check(
  prng: Prng,
  trace: (event: string) => void,
): Promise<void> {
  const sim = new SimLine()
  try {
    const socket = sim.line.socket(`${origin}/sync?session=sim`)
    await sim.flush()
    assert(socket.readyState === socket.OPEN, 'simulated direct socket opens')
    socket.send(new Blob(['first-blob']))
    socket.send('second-text')
    socket.send(new Blob(['third-blob']))
    await sim.flush()
    const want = JSON.stringify(['first-blob', 'second-text', 'third-blob'])
    assert(JSON.stringify(sim.lives[0]?.heard) === want, 'direct socket preserves Blob send order')
    socket.close(1000, 'done')
    await sim.flush()

    const ids = await saturate(sim, 'end')
    const w1 = tracked(sim.line.fetch(new Request(`${origin}/api/e1`)))
    const w2 = tracked(sim.line.fetch(new Request(`${origin}/api/e2`)))
    await sim.flush()
    const silent = prng.chance(0.5)
    trace(`line end silent=${silent ? 1 : 0}`)
    sim.hold()
    sim.respond(ids[0]!)
    queueMicrotask(() => {
      queueMicrotask(() => {
        if (silent) {
          sim.time.advance(line_silent_ms_max + 1)
          sim.line.ping()
        } else {
          sim.line.end('fault')
        }
      })
    })
    sim.release()
    await sim.flush()
    assert(w1.result() === 'TypeError', 'woken waiter fails cleanly on line end')
    assert(w2.result() === 'TypeError', 'queued waiter fails cleanly on line end')
    assert(sim.line.ended && sim.line.streams_open === 0, 'ended line holds zero streams')
  } finally {
    sim.line.end()
    await sim.flush()
  }
}

export async function line_simulate(prng: Prng, trace: (event: string) => void): Promise<void> {
  await cancel_handoff_check(prng, trace)
  await fifo_burst_check(prng, trace)
  await solo_fifo_check()
  await socket_and_shutdown_check(prng, trace)
}
