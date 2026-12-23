// Which upgrade requests Node's server aborts, asked on Node itself: serve_node serves there
// alone, and Bun 1.5.0's node:http does not tell of a connection lost during an upgrade.
import net from 'node:net'
import { serve_node } from '../../src/runtime/serve_node'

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

const common = { port: 0, hostname: '127.0.0.1', max_body_bytes: 1024 }

// A visitor who leaves before the answer: the request is aborted, and no socket opens.
async function left_early() {
  let asked: AbortSignal | null = null
  let opened = 0
  const release = Promise.withResolvers<void>()
  const server = await serve_node<null>({
    ...common,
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
  const signal = () => asked as AbortSignal | null
  try {
    const socket = net.connect(server.port, '127.0.0.1')
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    socket.write(upgrade_text('/pending'))
    await wait_until(() => signal() !== null)
    const before = signal()?.aborted
    socket.destroy()
    await wait_until(() => signal()?.aborted === true)
    const after = signal()?.aborted
    release.resolve()
    await new Promise((resolve) => setTimeout(resolve, 40))
    return { before, after, opened }
  } finally {
    release.resolve()
    await server.stop(true)
  }
}

// One taken and later closed, and one refused: both were answered, and neither is aborted.
async function answered() {
  const signals: Record<string, AbortSignal> = {}
  const server = await serve_node<null>({
    ...common,
    fetch(request, srv) {
      const { pathname } = new URL(request.url)
      signals[pathname] = request.signal
      if (pathname !== '/live') return new Response('no', { status: 403 })
      return srv.upgrade(request, { data: null }) ? undefined : new Response('bad', { status: 400 })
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
    const live = signals['/live']?.aborted

    const refused = net.connect(server.port, '127.0.0.1')
    await new Promise<void>((resolve) => refused.once('connect', resolve))
    const closed = new Promise<void>((resolve) => refused.once('close', () => resolve()))
    refused.resume()
    refused.write(upgrade_text('/refused'))
    await closed
    return { live, refused: signals['/refused']?.aborted }
  } finally {
    await server.stop(true)
  }
}

// A message sent behind the request, before its answer, is still heard once the socket opens.
async function sent_early() {
  const heard = Promise.withResolvers<string>()
  const server = await serve_node<null>({
    ...common,
    async fetch(request, srv) {
      await new Promise((resolve) => setTimeout(resolve, 60))
      srv.upgrade(request, { data: null })
      return undefined
    },
    websocket: {
      max_message_bytes: 1024,
      open() {},
      message(_, message) { heard.resolve(String(message)) },
      close() {},
    },
  })
  try {
    const socket = net.connect(server.port, '127.0.0.1')
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    socket.write(upgrade_text('/early'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The text frame 'hi', masked with zeros.
    socket.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0x68, 0x69]))
    const late = new Promise<string>((resolve) => setTimeout(resolve, 2000, 'nothing'))
    const words = await Promise.race([heard.promise, late])
    socket.destroy()
    return words
  } finally {
    await server.stop(true)
  }
}

console.log(JSON.stringify({
  left_early: await left_early(), answered: await answered(), sent_early: await sent_early(),
}))
process.exit(0)
