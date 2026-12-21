// Run Bombadil property-based UI exploration against a disposable seeded Yink board.
// Usage: bun run fuzz:ui [--seconds 30] [--route draw|home] [--screenshots] [--trace <file>]

import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const version = 'v0.9.0'
const release_base = `https://github.com/antithesishq/bombadil/releases/download/${version}`
const npm_asset = {
  name: 'bombadil-npm-package.tar.gz',
  sha256: '433dfb20d8b36ac6b5db7f048415dd8388a08cb97306e44fe0d4194dca152b57',
}
const binary_assets: Record<string, { name: string; sha256: string }> = {
  'darwin-arm64': {
    name: 'bombadil-aarch64-darwin',
    sha256: '032a89982290e4170f04ef723b8773d452eae7b18e00eeb7c7befb3a1209a837',
  },
  'linux-x64': {
    name: 'bombadil-x86_64-linux',
    sha256: '8c5d4a2963a2856931f3251630c5627b8b5e84cd1c5f02f0198f6db23c00b7a4',
  },
  'linux-arm64': {
    name: 'bombadil-aarch64-linux',
    sha256: '8e3203b60dd072436373b087e6d6da889460052a0b173ef75400a051bfbd8ba7',
  },
}

type Options = {
  seconds: number
  route: 'draw' | 'home'
  screenshots: boolean
  exit_on_violation: boolean
  trace: string
  bin: string | null
}

function args_parse(argv: string[]): Options {
  const opts: Options = {
    seconds: 30,
    route: 'draw',
    screenshots: false,
    exit_on_violation: true,
    trace: path.resolve('tmp/bombadil/last-trace.bin'),
    bin: process.env.BOMBADIL_BIN ?? null,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--seconds') opts.seconds = Number(argv[++i])
    else if (arg === '--route') opts.route = argv[++i] as 'draw' | 'home'
    else if (arg === '--screenshots') opts.screenshots = true
    else if (arg === '--no-exit-on-violation') opts.exit_on_violation = false
    else if (arg === '--trace') opts.trace = path.resolve(argv[++i] ?? '')
    else if (arg === '--bin') opts.bin = path.resolve(argv[++i] ?? '')
    else throw new Error(`Unknown flag: ${arg}`)
  }
  if (!Number.isFinite(opts.seconds) || opts.seconds <= 0 || opts.seconds > 3600) {
    throw new Error(`Invalid --seconds: ${opts.seconds}`)
  }
  if (opts.route !== 'draw' && opts.route !== 'home') {
    throw new Error(`Invalid --route: ${opts.route}`)
  }
  return opts
}

function sha256_file(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

async function download_verified(name: string, expected: string, dest: string): Promise<void> {
  if (fs.existsSync(dest) && sha256_file(dest) === expected) return
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const response = await fetch(`${release_base}/${name}`)
  if (!response.ok) throw new Error(`Failed downloading ${name}: HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) throw new Error(`SHA-256 mismatch for ${name}: ${actual}`)
  fs.writeFileSync(dest, bytes)
}

async function bombadil_prepare(override: string | null): Promise<{ bin: string; dir: string }> {
  const dir = path.resolve('tmp/bombadil', version)
  const pkg_dir = path.join(dir, 'node_modules', '@antithesishq', 'bombadil')
  if (!fs.existsSync(path.join(pkg_dir, 'package.json'))) {
    const tgz = path.join(dir, npm_asset.name)
    await download_verified(npm_asset.name, npm_asset.sha256, tgz)
    fs.mkdirSync(pkg_dir, { recursive: true })
    const tar = spawnSync('tar', ['-xzf', tgz, '-C', pkg_dir, '--strip-components=1'])
    if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr.toString()}`)
  }
  if (override) return { bin: override, dir }
  const key = `${process.platform}-${process.arch}`
  const asset = binary_assets[key]
  if (!asset) throw new Error(`Unsupported platform for Bombadil ${version}: ${key}`)
  const bin = path.join(dir, 'bombadil')
  await download_verified(asset.name, asset.sha256, bin)
  fs.chmodSync(bin, 0o755)
  return { bin, dir }
}

function chrome_find(): { executable: string; variant: 'headless-shell' | 'full' } {
  if (process.env.CHROME && fs.existsSync(process.env.CHROME)) {
    const variant = process.env.CHROME.includes('headless-shell') ? 'headless-shell' : 'full'
    return { executable: process.env.CHROME, variant }
  }
  const full = chromium.executablePath()
  const roots = [
    path.resolve(full, '..', '..', '..'),
    path.join(os.homedir(), 'Library/Caches/ms-playwright'),
    path.join(os.homedir(), '.cache/ms-playwright'),
  ]
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort()
    for (const dir of dirs.reverse()) {
      for (const hit of new Bun.Glob('**/chrome-headless-shell').scanSync(path.join(root, dir))) {
        return { executable: path.join(root, dir, hit), variant: 'headless-shell' }
      }
    }
  }
  return { executable: full, variant: 'full' }
}

async function free_port(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => resolve(port))
    })
  })
}

function cli_run(env: NodeJS.ProcessEnv, ...args: string[]): Record<string, unknown> {
  const result = spawnSync(process.execPath, ['src/cli/main.ts', ...args, '--json'], {
    env,
    encoding: 'utf8',
    timeout: 30_000,
  })
  const line = result.stdout.trim()
  if (result.status !== 0 || !line.startsWith('{')) {
    throw new Error(`CLI ${args[0]} failed (${result.status}): ${result.stderr || line}`)
  }
  return JSON.parse(line) as Record<string, unknown>
}

async function board_start(): Promise<{
  url_draw: string
  url_home: string
  stop: () => void
}> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-fuzz-')))
  const port = await free_port()
  for (const name of ['open', 'xdg-open']) {
    fs.writeFileSync(path.join(root, name), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  }
  fs.writeFileSync(path.join(root, 'native.generation'), `n1-${randomBytes(16).toString('hex')}`)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BOARD_DATA_DIR: root,
    PATH: `${root}:${process.env.PATH ?? ''}`,
    AUTO_SEND_PORT: '0',
  }
  delete env.TLDRAW_LICENSE_KEY
  delete env.TLDRAW_LICENSE
  cli_run(env, 'start', '--no-open', '--port', String(port))
  const binding = path.join(root, 'binding.json')
  const linked = cli_run(
    env, 'whiteboard-link', '--protocol', '4', '--owner', 'bombadil', '--out', binding,
  )
  cli_run(env, 'session-create', '--name', 'Second')
  cli_run(env, 'project-create', '--name', 'Mechanics')
  cli_run(
    env, 'whiteboard-say', '--binding', binding,
    '--idempotency-key', '00000000-0000-7000-8000-000000000001',
    '--message', 'Welcome to the board.',
  )
  const origin = `http://127.0.0.1:${port}`
  return {
    url_draw: `${origin}/s/${String(linked.session)}/draw`,
    url_home: `${origin}/draw`,
    stop: () => {
      try { cli_run(env, 'stop') } catch { /* ignore shutdown errors */ }
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

function trace_summary(bin: string, trace: string): { states: number; violations: string[] } {
  const out = spawnSync(bin, ['trace', trace, '--json'], { encoding: 'utf8', maxBuffer: 64e6 })
  if (out.error) throw new Error(`bombadil trace could not run: ${out.error.message}`)
  if (out.status !== 0) throw new Error(`bombadil trace exited with status ${out.status}`)
  let states = 0
  const violations = new Set<string>()
  for (const line of out.stdout.split('\n')) {
    if (!line.startsWith('{')) continue
    states += 1
    const obj = JSON.parse(line) as { violations?: { name?: string }[] }
    for (const v of obj.violations ?? []) violations.add(v.name ?? JSON.stringify(v))
  }
  return { states, violations: [...violations] }
}

async function main(): Promise<void> {
  const opts = args_parse(process.argv.slice(2))
  if (!fs.existsSync(path.resolve('dist/index.html'))) {
    const built = spawnSync(process.execPath, ['run', 'build'], { stdio: 'inherit' })
    if (built.status !== 0) process.exit(built.status ?? 1)
  }
  const { bin, dir } = await bombadil_prepare(opts.bin)
  const browser = chrome_find()
  const spec = path.resolve('tests/fuzz_ui_rules.mjs')
  fs.mkdirSync(path.dirname(opts.trace), { recursive: true })
  const board = await board_start()
  const url = opts.route === 'home' ? board.url_home : board.url_draw
  const args = [
    'browser', 'test',
    '--chrome-variant', browser.variant,
    '--chrome-grant-permissions', '',
    ...(browser.variant === 'full' ? ['--headless'] : []),
    ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : []),
    '--width', '820', '--height', '1180',
    '--time-limit', `${opts.seconds}s`,
    '--output-path', opts.trace,
    '--output-path-overwrite',
    ...(opts.screenshots ? [] : ['--no-screenshots']),
    ...(opts.exit_on_violation ? ['--exit-on-violation'] : []),
    url, spec,
  ]
  const started_ms = Date.now()
  try {
    console.log(`Fuzzing ${url} for ${opts.seconds}s with Bombadil ${version}...`)
    const run = spawnSync(bin, args, {
      cwd: dir,
      env: { ...process.env, CHROME: browser.executable },
      stdio: 'inherit',
    })
    const took_s = ((Date.now() - started_ms) / 1000).toFixed(1)
    if (run.error) throw new Error(`bombadil could not run: ${run.error.message}`)
    const summary = trace_summary(bin, opts.trace)
    console.log(
      `Done in ${took_s}s: ${summary.states} states, ` +
      `${summary.violations.length} violation types (${opts.trace})`,
    )
    if (summary.states === 0) {
      console.error(`No states explored in ${opts.trace}`)
      process.exitCode = 1
      return
    }
    if (summary.violations.length > 0 || run.status !== 0) {
      const exit = run.signal ? `signal ${run.signal}` : `exit ${run.status}`
      console.error('Violations:', summary.violations.join(', ') || exit)
      process.exitCode = 1
    }
  } finally {
    board.stop()
  }
}

await main()
