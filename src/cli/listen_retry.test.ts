import { expect, test } from 'bun:test'
import { listen_retry } from './listen_retry'

test('the daemon grace wait ignores wall-clock steps in both directions', async () => {
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms

  try {
    const forward = new AbortController()
    let waits = 0
    const early = await listen_retry(
      forward.signal,
      async () => 'daemon_absent',
      async () => {
        waits += 1
        if (waits === 1) wall_ms += 60_000
        else forward.abort()
      },
      () => 0,
      1_000,
    )
    expect(early).not.toBe('daemon_gone')
    expect(forward.signal.aborted).toBe(true)

    const backward = new AbortController()
    waits = 0
    const late = await listen_retry(
      backward.signal,
      async () => 'daemon_absent',
      async () => {
        waits += 1
        if (waits === 1) wall_ms -= 60_000
        if (waits >= 4) backward.abort()
        else await Bun.sleep(4)
      },
      () => 0,
      5,
    )
    expect(late).toBe('daemon_gone')
  } finally {
    Date.now = date_now
  }
})

test('a shutdown during a failed accepted write reports the failure', async () => {
  const { BoardEvents } = await import('../server/board_events')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { request_frame, stream_path } = await import('../shared/request_stream')
  const { stream_session, stream_socket } = await import('./whiteboard_listen')
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const events = BoardEvents.open(new SimulatedDisk())
  const queued = events.queue(
    'sketch_notify',
    'b'.repeat(16),
    1,
    '00000000-0000-7000-8000-000000000001',
    {
      request_id: '00000000-0000-7000-8000-000000000002',
      text: 'Hello.',
      include_sketch: false,
    },
  )
  expect(typeof queued).not.toBe('string')
  const data = request_frame(binding.session, binding.owner, events.stream_next(new Set())!)
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, srv) {
      if (srv.upgrade(request)) return
      return new Response(null, { status: 400 })
    },
    websocket: {
      open(ws) {
        ws.send(data)
      },
      message() {},
    },
  })
  const controller = new AbortController()
  try {
    const result = await listen_retry(controller.signal, () => {
      const socket = stream_socket(`ws://127.0.0.1:${server.port}${stream_path}`, {})
      return stream_session(socket, binding, controller.signal, (_line, done) => {
        controller.abort()
        done(Error('closed sink'))
      })
    })
    expect(result).toBe('output_failed')
  } finally {
    controller.abort()
    void server.stop(true)
  }
}, 10_000)
