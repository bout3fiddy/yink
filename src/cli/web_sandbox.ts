// Cross-platform sandboxing, URL/SSRF validation, and binary discovery for Blood Browser.
// Supports macOS (sandbox-exec) and Linux (bubblewrap / bwrap) with cleared environments so
// untrusted web pages cannot read host files, environment secrets, or loopback services.

import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'

export type WebPlatform = 'darwin' | 'linux' | 'other'
export type SandboxKind = 'sandbox-exec' | 'bwrap' | 'none'

export type SpawnSpec = {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Record<string, string>
  readonly sandbox: SandboxKind
  // Optional profile path created inside scratch_dir (macOS sandbox-exec).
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
}

export const web_url_length_max = 2048
export const web_timeout_ms_default = 15_000
export const web_timeout_ms_max = 30_000

const private_host_suffixes = ['.local', '.internal', '.localhost', '.home.arpa'] as const

export function platform_current(raw: NodeJS.Platform = process.platform): WebPlatform {
  if (raw === 'darwin') return 'darwin'
  if (raw === 'linux') return 'linux'
  return 'other'
}

// Rejects non-HTTP(S) schemes, embedded credentials, loopback, link-local, and RFC1918/ULA IPs
// before spawning the browser (defense in depth on top of blood-browser's own network policy).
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
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === '' || host === 'localhost' || private_host_suffixes.some((s) => host.endsWith(s))) {
    return { ok: false, error: 'Private and loopback hosts are not allowed.' }
  }
  if (is_private_ip(host)) {
    return { ok: false, error: 'Private and loopback IP addresses are not allowed.' }
  }
  return { ok: true, url: parsed.toString() }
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
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT / Tailscale
  return false
}

function is_private_ipv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::' || lower === '::1') return true
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true // ULA fc00::/7
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true // Link-local fe80::/10
  }
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length)
    if (net.isIP(mapped) === 4) return is_private_ipv4(mapped)
    // WHATWG URL normalises ::ffff:a.b.c.d into two 16-bit hex groups ::ffff:aabb:ccdd.
    const hex_parts = mapped.split(':')
    if (hex_parts.length === 2) {
      const hi = Number.parseInt(hex_parts[0]!, 16)
      const lo = Number.parseInt(hex_parts[1]!, 16)
      if (Number.isInteger(hi) && Number.isInteger(lo) && hi >= 0 && hi <= 0xffff && lo >= 0 && lo <= 0xffff) {
        const ipv4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
        return is_private_ipv4(ipv4)
      }
    }
  }
  return false
}

// Escapes a path for Apple Seatbelt (.sb) double-quoted string literals.
export function seatbelt_quote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

// Generates a macOS sandbox-exec profile that denies reading user homes/volumes, denies all
// writes outside scratch_dir and /dev/null, and blocks outbound loopback connections.
export function darwin_sandbox_profile(
  binary_dir: string,
  scratch_dir: string,
  home_dir: string,
): string {
  assert(path.isAbsolute(binary_dir), 'binary_dir is absolute')
  assert(path.isAbsolute(scratch_dir), 'scratch_dir is absolute')
  const deny_roots = ['/Users', '/Volumes']
  if (path.isAbsolute(home_dir) && !home_dir.startsWith('/Users/')) {
    deny_roots.push(home_dir)
  }
  const deny_lines = deny_roots.map((root) => `  (subpath ${seatbelt_quote(root)})`).join('\n')
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-read*',
    deny_lines,
    ')',
    `(allow file-read* (subpath ${seatbelt_quote(binary_dir)}) (subpath ${seatbelt_quote(scratch_dir)}))`,
    '(deny file-write*)',
    `(allow file-write* (literal "/dev/null") (subpath ${seatbelt_quote(scratch_dir)}))`,
    '(deny network-outbound (remote ip "localhost:*"))',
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

// Builds the OS-specific sandboxed invocation. Fails closed on Linux/macOS when the OS sandbox
// tool is missing unless allow_unsandboxed is explicitly enabled.
export function sandbox_plan(ctx: SandboxContext): SandboxPlan {
  assert(path.isAbsolute(ctx.binary_path), 'binary_path is absolute')
  assert(path.isAbsolute(ctx.scratch_dir), 'scratch_dir is absolute')
  const env = clean_env(ctx.scratch_dir)
  const binary_dir = path.dirname(ctx.binary_path)
  const binary_name = path.basename(ctx.binary_path)

  if (ctx.platform === 'darwin') {
    if (ctx.sandbox_exec_path !== null) {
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
    if (!ctx.allow_unsandboxed) {
      return {
        ok: false,
        code: 'sandbox_unavailable',
        message: 'macOS sandbox-exec was not found; refusing to run blood-browser unsandboxed.',
      }
    }
  } else if (ctx.platform === 'linux') {
    if (ctx.bwrap_path !== null) {
      const container_work = '/tmp/work'
      const container_bin_dir = '/opt/blood-browser'
      const container_bin = `${container_bin_dir}/${binary_name}`
      // Rewrite any scratch_dir file arguments (such as screenshot -o paths) into /tmp/work.
      const mapped_args = ctx.binary_args.map((arg) =>
        arg.startsWith(ctx.scratch_dir)
          ? container_work + arg.slice(ctx.scratch_dir.length)
          : arg,
      )
      const bwrap_args: string[] = [
        '--unshare-ipc',
        '--unshare-pid',
        '--unshare-uts',
        '--die-with-parent',
        '--new-session',
        '--clearenv',
        '--setenv', 'PATH', '/usr/bin:/bin',
        '--setenv', 'HOME', container_work,
        '--setenv', 'TMPDIR', container_work,
        '--setenv', 'LANG', 'C.UTF-8',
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
        '--proc', '/proc',
        '--dev', '/dev',
        '--tmpfs', '/tmp',
        '--bind', ctx.scratch_dir, container_work,
        '--ro-bind', binary_dir, container_bin_dir,
        container_bin,
        ...mapped_args,
      ]
      return {
        ok: true,
        spec: {
          command: ctx.bwrap_path,
          args: bwrap_args,
          env,
          sandbox: 'bwrap',
        },
      }
    }
    if (!ctx.allow_unsandboxed) {
      return {
        ok: false,
        code: 'sandbox_unavailable',
        message:
          'Linux bubblewrap (bwrap) was not found. Install bubblewrap (e.g. apt install bubblewrap) ' +
          'or set YINK_WEB_UNSANDBOXED=1 to run without an OS sandbox.',
      }
    }
  } else if (!ctx.allow_unsandboxed) {
    return {
      ok: false,
      code: 'sandbox_unavailable',
      message: `No OS sandbox is configured for platform "${ctx.platform}".`,
    }
  }

  return {
    ok: true,
    spec: {
      command: ctx.binary_path,
      args: [...ctx.binary_args],
      env,
      sandbox: 'none',
    },
  }
}

export function executable_find(name: string, env_path: string = process.env.PATH ?? ''): string | null {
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

// Finds the blood-browser binary across macOS and Linux:
// 1. YINK_BLOOD_BROWSER env var
// 2. blood-browser on PATH
// 3. <data_dir>/bin/blood-browser
// 4. Cached npx package under ~/.npm/_npx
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
    // No npx cache present.
  }

  return null
}
