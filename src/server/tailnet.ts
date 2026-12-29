import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { time_real } from '../shared/time'
import { assert } from '../shared/assert'

const status_timeout_ms = 1000
const status_bytes_max = 64 * 1024
const cache_ttl_ms = 3000
const waiters_max = 8
const self_ips_max = 16

const mac_clients = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/opt/homebrew/bin/tailscale',
  '/usr/local/bin/tailscale',
] as const

const status_args = ['status', '--json', '--peers=false']
const serve_args = ['serve', 'status', '--json']

function mac_asked(args: readonly string[]): Promise<string | null> {
  assert(args.length >= 1 && args.length <= 4, 'the question is one fixed, short command')

  if (process.platform === 'darwin') {
    for (const file of mac_clients) {
      try {
        accessSync(file, constants.X_OK)
      } catch {
        continue
      }

      return tailnet_status(file, args)
    }
  }

  return Promise.resolve(null)
}

const mac_status = () => mac_asked(status_args)

export function tailnet_status(
  file: string,
  args: readonly string[] = status_args,
): Promise<string | null> {
  assert(file.startsWith('/'), 'only a local absolute executable path is used')
  assert(status_timeout_ms < cache_ttl_ms, 'a slow probe cannot consume every refresh')

  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, TAILSCALE_BE_CLI: '1' },
        encoding: 'utf8',
        timeout: status_timeout_ms,
        maxBuffer: status_bytes_max,
        killSignal: 'SIGKILL',
      },
      (error, stdout) => resolve(error ? null : stdout),
    )
  })
}

function tailnet_ipv4(status: string | null, interfaces: typeof networkInterfaces): string | null {
  if (!status || Buffer.byteLength(status) > status_bytes_max) return null

  let parsed: {
    BackendState?: unknown
    TailscaleIPs?: unknown
    Self?: { Online?: unknown; TailscaleIPs?: unknown }
  } | null

  try {
    parsed = JSON.parse(status)
  } catch {
    return null
  }

  if (parsed?.BackendState !== 'Running' || parsed.Self?.Online === false) return null

  const ips = parsed.TailscaleIPs ?? parsed.Self?.TailscaleIPs

  if (!Array.isArray(ips) || ips.length > self_ips_max) return null

  assert(ips.length <= self_ips_max, 'only this machine’s few addresses are compared')

  let local: ReturnType<typeof networkInterfaces>

  try {
    local = interfaces()
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error

    return null
  }

  for (const entries of Object.values(local)) {
    for (const entry of entries ?? []) {
      if (!entry.internal && isIPv4(entry.address) && ips.includes(entry.address)) {
        assert(isIPv4(entry.address), 'only a local IPv4 address is advertised')
        return entry.address
      }
    }
  }

  return null
}

type Site = { Handlers?: Record<string, { Proxy?: unknown }> }

export function serve_origin(status: string | null, port: number): string | null {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')

  if (!status || Buffer.byteLength(status) > status_bytes_max) return null

  let parsed: { Web?: unknown; AllowFunnel?: unknown } | null

  try {
    parsed = JSON.parse(status)
  } catch {
    return null
  }

  const web = parsed?.Web

  if (!web || typeof web !== 'object') return null

  const funnel = (parsed?.AllowFunnel ?? {}) as Record<string, unknown>
  assert(port < 65536, 'a port fits sixteen bits')
  assert(typeof funnel === 'object', 'what is open to the internet is listed by front')
  const backs = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]

  for (const [front, site] of Object.entries(web as Record<string, unknown>)) {
    const host = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net):443$/.exec(front)?.[1]
    const root = (site as Site | null)?.Handlers?.['/']

    if (host && funnel[front] !== true && backs.some((back) => back === root?.Proxy)) {
      return `https://${host}`
    }
  }

  return null
}

function probe_shared(
  read: () => Promise<string | null>,
  now_ms: () => number,
): () => Promise<string | null> {
  type Probe =
    | { phase: 'cold' }
    | { phase: 'probing'; done: Promise<string | null> }
    | { phase: 'fresh'; answer: string | null; expires_ms: number }
  let probe: Probe = { phase: 'cold' }
  let waiters = 0

  return async () => {
    assert(cache_ttl_ms > 0, 'an answer is remembered for a moment')
    assert(waiters >= 0 && waiters <= waiters_max, 'waiting sheets are counted in their bound')

    if (probe.phase === 'fresh' && now_ms() < probe.expires_ms) return probe.answer

    if (waiters === waiters_max) return null

    if (probe.phase !== 'probing') {
      const done = read().then(
        (answer) => {
          probe = { phase: 'fresh', answer, expires_ms: now_ms() + cache_ttl_ms }
          return answer
        },
        (error) => {
          probe = { phase: 'cold' }
          throw error
        },
      )
      probe = { phase: 'probing', done }
    }

    waiters += 1
    assert(waiters <= waiters_max, 'a status probe has bounded subscribers')
    try {
      return await probe.done
    } finally {
      assert(waiters > 0, 'a returning sheet was counted')
      waiters -= 1
    }
  }
}

export function secure_discovery(
  read = () => mac_asked(serve_args),
  now_ms = time_real.elapsed_ms,
): (port: number) => Promise<string | null> {
  const discover = probe_shared(read, now_ms)
  return async (port) => {
    assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
    return serve_origin(await discover(), port)
  }
}

export function tailnet_discovery(
  read = mac_status,
  interfaces = networkInterfaces,
  now_ms = time_real.elapsed_ms,
): () => Promise<string | null> {
  return probe_shared(async () => tailnet_ipv4(await read(), interfaces), now_ms)
}
