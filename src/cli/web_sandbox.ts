import dns from 'node:dns/promises'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { assert } from '../shared/assert'

export type WebPlatform = 'darwin' | 'linux' | 'other'
export type SandboxKind = 'sandbox-exec' | 'bwrap' | 'none'

export type SpawnSpec = {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Record<string, string>
  readonly sandbox: SandboxKind
  readonly profile_path?: string
}

export type SandboxPlan =
  | { readonly ok: true; readonly spec: SpawnSpec }
  | { readonly ok: false; readonly code: string; readonly message: string }

export type SandboxContext = {
  readonly platform: WebPlatform
  readonly binary_path: string
  readonly binary_args: readonly string[]
  readonly scratch_dir: string
  readonly home_dir: string
  readonly bwrap_path: string | null
  readonly sandbox_exec_path: string | null
  readonly allow_unsandboxed: boolean
  readonly proxy_url?: string
}

export const web_url_length_max = 2048
export const web_timeout_ms_default = 15_000
export const web_timeout_ms_max = 30_000

const private_host_suffixes = [
  '.local',
  '.internal',
  '.localhost',
  '.localdomain',
  '.localdomain6',
  '.localdomain4',
  '.home.arpa',
] as const
const private_host_names = new Set(['localhost', 'home.arpa'])

export function platform_current(raw: NodeJS.Platform = process.platform): WebPlatform {
  if (raw === 'darwin') return 'darwin'
  if (raw === 'linux') return 'linux'
  return 'other'
}

export function web_url_validate(
  raw: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > web_url_length_max) {
    return { ok: false, error: `URL must be 1 to ${web_url_length_max} characters.` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'URL must be a valid absolute http:// or https:// address.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' }
  }
  const host = ipv4_spelling(parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    .replace(/\.+$/u, ''))
  const single_label = net.isIP(host) === 0 && !host.includes('.')
  if (
    host === '' ||
    private_host_names.has(host) ||
    single_label ||
    private_host_suffixes.some((s) => host.endsWith(s))
  ) {
    return { ok: false, error: 'Private and loopback hosts are not allowed.' }
  }
  if (is_private_ip(host)) {
    return { ok: false, error: 'Private and loopback IP addresses are not allowed.' }
  }
  return { ok: true, url: parsed.toString() }
}

function ipv4_spelling(host: string): string {
  if (!host.includes('.') || host.includes(':') || net.isIP(host) !== 0) return host

  try {
    return new URL(`http://${host}/`).hostname
  } catch {
    return host
  }
}

export function is_private_ip(host: string): boolean {
  const version = net.isIP(host)
  if (version === 4) return is_private_ipv4(host)
  if (version === 6) return is_private_ipv6(host)
  return false
}

function is_private_ipv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 192 && b === 0 && parts[2] === 0 && parts[3] === 192) return true
  return false
}

function ipv6_groups(ip: string): number[] | null {
  const halves = ip.toLowerCase().split('::')
  if (halves.length > 2) return null
  const parse_side = (side: string): number[] | null => {
    if (side === '') return []
    const parts = side.split(':')
    const out: number[] = []
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!
      if (i === parts.length - 1 && part.includes('.')) {
        const quad = part.split('.').map(Number)
        if (quad.length !== 4 || quad.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null
        }
        const [a, b, c, d] = quad as [number, number, number, number]
        out.push((a << 8) | b, (c << 8) | d)
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(part)) return null
        out.push(Number.parseInt(part, 16))
      }
    }
    return out
  }
  const first = parse_side(halves[0]!)
  const last = halves.length === 2 ? parse_side(halves[1]!) : []
  if (first === null || last === null) return null
  if (halves.length === 1) return first.length === 8 ? first : null
  const missing = 8 - first.length - last.length
  if (missing < 1) return null
  return [...first, ...Array<number>(missing).fill(0), ...last]
}

function is_private_ipv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::' || lower === '::1') return true
  const groups = ipv6_groups(lower)
  if (groups === null) return false
  if ((groups[0]! & 0xff00) === 0xff00) return true
  if ((groups[0]! & 0xfe00) === 0xfc00) return true
  if ((groups[0]! & 0xffc0) === 0xfe80) return true
  if ((groups[0]! & 0xffc0) === 0xfec0) return true
  const local = (hi: number, lo: number) =>
    is_private_ipv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  const empty = (from: number, to: number) => groups.slice(from, to).every((n) => n === 0)
  const hi = groups[6]!
  const lo = groups[7]!
  if (empty(0, 5) && groups[5] === 0xffff) return local(hi, lo)
  if (empty(0, 4) && groups[4] === 0xffff && groups[5] === 0) return local(hi, lo)
  if (empty(0, 6)) return local(hi, lo)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (empty(2, 6)) return local(hi, lo)
    if (groups[2] === 1) return true
  }
  if (groups[0] === 0x2002) return local(groups[1]!, groups[2]!)
  return false
}

export function seatbelt_quote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

export function darwin_sandbox_profile(
  binary_dir: string,
  scratch_dir: string,
  home_dir: string,
  proxy_url?: string,
): string {
  assert(path.isAbsolute(binary_dir), 'binary_dir is absolute')
  assert(path.isAbsolute(scratch_dir), 'scratch_dir is absolute')
  const deny_roots = ['/Users', '/Volumes']
  if (path.isAbsolute(home_dir) && !home_dir.startsWith('/Users/')) {
    deny_roots.push(home_dir)
  }
  const deny_lines = deny_roots.map((root) => `  (subpath ${seatbelt_quote(root)})`).join('\n')
  const allow_read =
    `(allow file-read* (subpath ${seatbelt_quote(binary_dir)}) ` +
    `(subpath ${seatbelt_quote(scratch_dir)}))`
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-read*',
    deny_lines,
    ')',
    allow_read,
    '(deny file-write*)',
    `(allow file-write* (literal "/dev/null") (subpath ${seatbelt_quote(scratch_dir)}))`,
    '(deny network-outbound (remote ip "localhost:*"))',
    ...(proxy_url === undefined ? [] : [
      '(deny network-outbound)',
      `(allow network-outbound (remote ip ${seatbelt_quote(new URL(proxy_url).host)}))`,
    ]),
  ].join('\n')
}

export function clean_env(scratch_dir: string): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin',
    HOME: scratch_dir,
    TMPDIR: scratch_dir,
    LANG: 'C.UTF-8',
  }
}

export function web_proxy_env(proxy_url: string): Record<string, string> {
  return {
    NO_PROXY: '<-loopback>', no_proxy: '<-loopback>',
    HTTP_PROXY: proxy_url, HTTPS_PROXY: proxy_url,
    ALL_PROXY: proxy_url, http_proxy: proxy_url, https_proxy: proxy_url, all_proxy: proxy_url,
  }
}

function linux_bwrap_args(ctx: SandboxContext): string[] {
  const binary_dir = path.dirname(ctx.binary_path)
  const binary_name = path.basename(ctx.binary_path)
  const container_work = '/tmp/work'
  const container_bin_dir = '/opt/blood-browser'
  const container_bin = `${container_bin_dir}/${binary_name}`
  const mapped_args = ctx.binary_args.map((arg) =>
    arg.startsWith(ctx.scratch_dir)
      ? container_work + arg.slice(ctx.scratch_dir.length)
      : arg,
  )
  return [
    '--unshare-ipc', '--unshare-pid', '--unshare-uts',
    '--die-with-parent', '--new-session', '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'HOME', container_work,
    '--setenv', 'TMPDIR', container_work,
    '--setenv', 'LANG', 'C.UTF-8',
    ...Object.entries(ctx.proxy_url === undefined ? {} : web_proxy_env(ctx.proxy_url))
      .flatMap(([key, value]) => ['--setenv', key, value]),
    '--ro-bind', '/usr', '/usr',
    '--ro-bind-try', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind-try', '/etc/ssl', '/etc/ssl',
    '--ro-bind-try', '/etc/ca-certificates', '/etc/ca-certificates',
    '--ro-bind-try', '/etc/pki', '/etc/pki',
    '--ro-bind-try', '/etc/resolv.conf', '/etc/resolv.conf',
    '--ro-bind-try', '/etc/hosts', '/etc/hosts',
    '--ro-bind-try', '/etc/nsswitch.conf', '/etc/nsswitch.conf',
    '--ro-bind-try', '/etc/fonts', '/etc/fonts',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    '--bind', ctx.scratch_dir, container_work,
    '--ro-bind', binary_dir, container_bin_dir,
    container_bin,
    ...mapped_args,
  ]
}

export function sandbox_plan(ctx: SandboxContext): SandboxPlan {
  assert(path.isAbsolute(ctx.binary_path), 'binary_path is absolute')
  assert(path.isAbsolute(ctx.scratch_dir), 'scratch_dir is absolute')
  const env = {
    ...clean_env(ctx.scratch_dir),
    ...(ctx.proxy_url === undefined ? {} : web_proxy_env(ctx.proxy_url)),
  }

  if (ctx.allow_unsandboxed) {
    return {
      ok: true,
      spec: { command: ctx.binary_path, args: [...ctx.binary_args], env, sandbox: 'none' },
    }
  }
  if (ctx.platform === 'darwin' && ctx.sandbox_exec_path !== null) {
    const profile_path = path.join(ctx.scratch_dir, 'blood-browser.sb')
    return {
      ok: true,
      spec: {
        command: ctx.sandbox_exec_path,
        args: ['-f', profile_path, ctx.binary_path, ...ctx.binary_args],
        env,
        sandbox: 'sandbox-exec',
        profile_path,
      },
    }
  }
  if (ctx.platform === 'linux' && ctx.bwrap_path !== null) {
    return {
      ok: true,
      spec: { command: ctx.bwrap_path, args: linux_bwrap_args(ctx), env, sandbox: 'bwrap' },
    }
  }
  const message =
    ctx.platform === 'linux'
      ? 'Linux bubblewrap (bwrap) was not found. Install bubblewrap ' +
        '(e.g. apt install bubblewrap) or set YINK_WEB_UNSANDBOXED=1.'
      : `No OS sandbox is available for platform "${ctx.platform}".`
  return { ok: false, code: 'sandbox_unavailable', message }
}

type WebTarget = { url: URL; port: number; address: string; family: 4 | 6 }

type WebProxy = {
  readonly closing: () => boolean
  readonly requests: Set<http.ClientRequest>
  readonly upstreams: Set<net.Socket>
}

async function public_target(raw: string): Promise<WebTarget | null> {
  const checked = web_url_validate(raw)
  if (!checked.ok) return null
  const url = new URL(checked.url)
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/u, '')
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  const literal = net.isIP(host)
  const addresses = await (literal === 0
    ? dns.lookup(host, { all: true })
    : Promise.resolve([{ address: host, family: literal }])).catch(() => [])
  if (addresses.length === 0 || addresses.some((one) => is_private_ip(one.address))) return null
  const first = addresses[0]!
  return { url, port, address: first.address, family: first.family === 6 ? 6 : 4 }
}

async function proxy_http(
  proxy: WebProxy,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> {
  const raw = request.url ?? ''
  const absolute = /^[a-z]+:\/\//iu.test(raw)
  const target = await public_target(absolute ? raw : `http://${request.headers.host ?? ''}${raw}`)
  if (target?.url.protocol !== 'http:' || proxy.closing() || response.destroyed) {
    response.destroy()
    return
  }
  const headers: http.OutgoingHttpHeaders = { ...request.headers, host: target.url.host }
  delete headers['proxy-connection']
  const outbound = http.request({
    host: target.address,
    family: target.family,
    port: target.port,
    method: request.method,
    path: `${target.url.pathname}${target.url.search}`,
    headers,
    agent: false,
  }, (incoming) => {
    response.writeHead(incoming.statusCode ?? 502, incoming.headers)
    incoming.pipe(response)
  })
  proxy.requests.add(outbound)
  outbound.once('close', () => proxy.requests.delete(outbound))
  outbound.once('error', () => response.destroy())
  request.once('aborted', () => outbound.destroy())
  response.once('close', () => outbound.destroy())
  request.pipe(outbound)
}

async function proxy_connect(
  proxy: WebProxy,
  request: http.IncomingMessage,
  client: Duplex,
  head: Buffer,
): Promise<void> {
  const target = await public_target(`http://${request.url ?? ''}`)
  if (target === null || proxy.closing() || client.destroyed) {
    client.destroy()
    return
  }
  const upstream = net.connect({ host: target.address, port: target.port, family: target.family })
  proxy.upstreams.add(upstream)
  upstream.once('close', () => {
    proxy.upstreams.delete(upstream)
    client.destroy()
  })
  upstream.once('error', () => client.destroy())
  upstream.once('connect', () => {
    if (proxy.closing() || client.destroyed) return upstream.destroy()
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length > 0) upstream.write(head)
    upstream.pipe(client)
    client.pipe(upstream)
  })
  client.once('error', () => upstream.destroy())
  client.once('close', () => upstream.destroy())
}

export type WebProxyOpen =
  | { readonly ok: true; readonly url: string; readonly close: () => Promise<void> }
  | { readonly ok: false; readonly message: string }

export async function web_proxy_open(): Promise<WebProxyOpen> {
  const sockets = new Set<Duplex>()
  const requests = new Set<http.ClientRequest>()
  const upstreams = new Set<net.Socket>()
  let closing = false
  const proxy = { closing: () => closing, requests, upstreams }
  const server = http.createServer((request, response) => {
    void proxy_http(proxy, request, response).catch(() => response.destroy())
  })
  server.on('connect', (request, client, head) => {
    void proxy_connect(proxy, request, client, head).catch(() => client.destroy())
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_error, socket) => socket.destroy())
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
  } catch {
    return { ok: false, message: 'Could not start the web research proxy.' }
  }
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    return { ok: false, message: 'Could not start the web research proxy.' }
  }
  const close = () => {
    closing = true
    for (const socket of sockets) socket.destroy()
    for (const outbound of requests) outbound.destroy()
    for (const upstream of upstreams) upstream.destroy()
    return new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }
  return { ok: true, url: `http://127.0.0.1:${address.port}`, close }
}

export function executable_find(
  name: string,
  env_path: string = process.env.PATH ?? '',
): string | null {
  if (path.isAbsolute(name)) {
    return is_executable(name) ? name : null
  }
  for (const dir of env_path.split(path.delimiter)) {
    if (dir === '') continue
    const candidate = path.join(dir, name)
    if (is_executable(candidate)) return candidate
  }
  return null
}

function is_executable(file_path: string): boolean {
  try {
    fs.accessSync(file_path, fs.constants.X_OK)
    return fs.statSync(file_path).isFile()
  } catch {
    return false
  }
}

export function blood_browser_find(
  data_dir: string,
  env: NodeJS.ProcessEnv = process.env,
  home_dir: string = os.homedir(),
): string | null {
  const explicit = env.YINK_BLOOD_BROWSER?.trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    return is_executable(resolved) ? fs.realpathSync(resolved) : null
  }

  const on_path = executable_find('blood-browser', env.PATH ?? '')
  if (on_path !== null) return fs.realpathSync(on_path)

  const in_data = path.join(data_dir, 'bin', 'blood-browser')
  if (is_executable(in_data)) return fs.realpathSync(in_data)

  const npx_root = path.join(home_dir, '.npm', '_npx')
  try {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
    const plat = process.platform === 'darwin' ? 'darwin' : 'linux'
    const pkg = `@context-dot-dev/blood-browser-${plat}-${arch}`
    for (const entry of fs.readdirSync(npx_root)) {
      const candidate = path.join(npx_root, entry, 'node_modules', pkg, 'bin', 'blood-browser')
      if (is_executable(candidate)) return fs.realpathSync(candidate)
    }
  } catch {
  }

  return null
}
