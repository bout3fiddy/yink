// A private network of a person's own devices, laid over all others by Tailscale: a computer in it
// has one more address, at which the others find it from anywhere. Its program says how it stands.
// It may also stand before a server of the computer, under a name with https.

import type { Computer } from './computer'
import type { ClientSocket, Host, Network, ServerSocket } from './network'
import { pick } from './chance'
import type { Prng } from '../prng'
import type { Answer } from './programs'
import type { Program } from './program'

export type TailnetState = 'Running' | 'Stopped' | 'NeedsLogin' | 'Starting'
// Whether it stands before the board, for the devices in it alone or for the whole internet.
export type Front = 'none' | 'private' | 'internet'
export const tail_name = 'ada-mac.tail1234.ts.net'

const files = ['/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] as const
const daemon = '/opt/homebrew/bin/tailscaled'

export class Tailnet {
  // What goes wrong with it: how it stands, and whether its program says something else than it
  // should, or nothing.
  state: TailnetState = 'Running'
  odd = false
  private readonly places: Host[] = []

  constructor(
    private readonly network: Network,
    private readonly mac: Computer,
    private readonly prng: Prng,
    readonly front: Front,
    private readonly port: number,
    // Whether all trouble is over.
    private readonly well: () => boolean,
  ) {
    network.overlay = (host) => this.address(host)
    mac.install(pick(prng, files), { answer: ({ args }) => this.answer(args) })
    this.join(mac.host)
    if (front === 'none') return
    mac.host.names.push(tail_name)
    mac.install(daemon, { live: (program) => this.stands_before(program) })
    const start = () => void mac.start(daemon, [], { name: 'tailscaled' })
    start()
    mac.started_by_itself.push(start)
  }

  private get stands(): TailnetState {
    return this.well() ? 'Running' : this.state
  }

  join(host: Host): void {
    if (!this.places.includes(host)) this.places.push(host)
  }

  // Null for one that is not in it, or for all while the computer itself is not.
  address(host: Host): string | null {
    const at = this.places.indexOf(host)
    return at < 0 || this.stands !== 'Running' ? null : `100.101.1.${at + 1}`
  }

  private answer(args: readonly string[]): Answer | null {
    if (this.odd && !this.well()) {
      return pick<Answer | null>(this.prng, [null, { code: 1, stderr: 'failed to connect' },
        { code: 0, stdout: '' }, { code: 0, stdout: 'null' }, { code: 0, stdout: '{"Backe' },
        { code: 0, stdout: '{"BackendState":"Running","TailscaleIPs":"100.101.1.1","Web":[]}' },
        { code: 0, stdout: `{"BackendState":"Running","x":"${'x'.repeat(70_000)}"}` }])
    }
    const said = args[0] === 'serve' ? this.fronts() : this.status()
    return { code: 0, stdout: `${JSON.stringify(said, null, 2)}\n` }
  }

  private status() {
    const own = this.address(this.mac.host)
    const ips = own === null ? null : [own, 'fd7a:115c:a1e0::1']
    return {
      Version: '1.92.3', BackendState: this.stands, TailscaleIPs: ips,
      Self: { HostName: this.mac.host.name, Online: own !== null, TailscaleIPs: ips },
    }
  }

  private fronts() {
    if (this.front === 'none') return {}
    const at = `${tail_name}:443`
    return {
      TCP: { 443: { HTTPS: true } },
      Web: { [at]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${this.port}` } } } },
      ...(this.front === 'internet' && { AllowFunnel: { [at]: true } }),
    }
  }

  // It hands on what it is asked, and says for whom.
  private stands_before(program: Program): void {
    const { network } = this
    type Data = { inner: ClientSocket; early: (string | Uint8Array)[] }
    network.serve(program.place, {
      port: 443,
      fetch: async (request, server) => {
        const url = new URL(request.url)
        const from = server.requestIP(request)?.address ?? ''
        const headers = new Headers(request.headers)
        headers.set('host', tail_name)
        headers.set('x-forwarded-for', from)
        headers.set('x-forwarded-proto', 'https')
        headers.set('x-forwarded-host', tail_name)
        const inside = `127.0.0.1:${this.port}${url.pathname}${url.search}`
        if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
          const inner = network.connect(program.place, `ws://${inside}`,
            Object.fromEntries(headers))
          inner.binaryType = 'arraybuffer'
          return server.upgrade(request, { data: { inner, early: [] } satisfies Data })
            ? undefined : new Response(null, { status: 400 })
        }
        const body = request.method === 'GET' || request.method === 'HEAD' ? null
          : await request.arrayBuffer()
        return program.fetch(`http://${inside}`, {
          method: request.method, headers, redirect: 'manual', ...(body !== null && { body }),
        }).catch(() => new Response(null, { status: 502 }))
      },
      websocket: {
        open: (socket) => joined(socket, socket.data as Data),
        message: (socket, message) => {
          const { inner, early } = socket.data as Data
          if (inner.readyState === 0) early.push(message)
          else if (inner.readyState === 1) inner.send(message)
        },
        close: (socket, code, reason) => (socket.data as Data).inner.close(
          code >= 3000 ? code : 1000, reason),
      },
    })
  }
}

function joined(socket: ServerSocket, { inner, early }: {
  inner: ClientSocket; early: (string | Uint8Array)[]
}): void {
  const send = () => { for (const one of early.splice(0)) inner.send(one) }
  if (inner.readyState === 1) send()
  inner.addEventListener('open', send)
  inner.addEventListener('message', (event) => {
    const { data } = event as MessageEvent<string | ArrayBuffer>
    socket.send(typeof data === 'string' ? data : new Uint8Array(data))
  })
  inner.addEventListener('close', () => socket.close(1001, ''))
}
