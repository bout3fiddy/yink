import { expect, test } from 'bun:test'
import net from 'node:net'
import { serve_node } from './serve_node'

function upgrade_text(pathname: string): string {
  return [
    `GET ${pathname} HTTP/1.1`,
    'Host: 127.0.0.1',
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    '',
    '',
  ].join('\r\n')
}

async function wait_until(done: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms
  while (!done() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10))
}

test('upgrade request aborts on early disconnect and skips dead socket open', async () => {
  let asked: AbortSignal | null = null
  let opened = 0
  const release = Promise.withResolvers<void>()
  const server = await serve_node<null>({
    port: 0,
    hostname: '127.0.0.1',
    max_body_bytes: 1024,
    async fetch(request, srv) {
      asked = request.signal
      await release.promise
      srv.upgrade(request, { data: null })
      return undefined
    },
    websocket: {
      max_message_bytes: 1024,
      open() { opened += 1 },
      message() {},
      close() {},
    },
  })

  try {
    const socket = net.connect(server.port, '127.0.0.1')
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    socket.write(upgrade_text('/pending'))
    await wait_until(() => asked !== null)
    expect(asked!.aborted).toBe(false)
    socket.destroy()
    await wait_until(() => asked!.aborted)
    expect(asked!.aborted).toBe(true)
    release.resolve()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(opened).toBe(0)
  } finally {
    release.resolve()
    await server.stop(true)
  }
})

test('answered upgrade requests stay unaborted after WebSocket close or refusal', async () => {
  let [live_signal, refused_signal] = [null as AbortSignal | null, null as AbortSignal | null]
  const server = await serve_node<null>({
    port: 0,
    hostname: '127.0.0.1',
    max_body_bytes: 1024,
    fetch(request, srv) {
      if (new URL(request.url).pathname === '/live') {
        live_signal = request.signal
        return srv.upgrade(request, { data: null })
          ? undefined
          : new Response('bad', { status: 400 })
      }
      refused_signal = request.signal
      return new Response('no', { status: 403 })
    },
    websocket: { max_message_bytes: 1024, open() {}, message() {}, close() {} },
  })

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/live`)
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve())
      ws.addEventListener('error', reject)
    })
    ws.close()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(live_signal?.aborted).toBe(false)

    const refused = net.connect(server.port, '127.0.0.1')
    await new Promise<void>((resolve) => refused.once('connect', resolve))
    const closed = new Promise<void>((resolve) => refused.once('close', resolve))
    refused.write(upgrade_text('/refused'))
    await closed
    expect(refused_signal?.aborted).toBe(false)
  } finally {
    await server.stop(true)
  }
})
