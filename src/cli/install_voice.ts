import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { config_file_write } from './context_files'
import type { Terminal } from './install_terminal'

export type Hear = 'here' | 'openai' | 'groq'
export type Voice = { readonly hear: 'here' } | { readonly hear: 'openai' | 'groq'; key: string }

export const service_models: Record<Exclude<Hear, 'here'>, string> = {
  openai: 'https://api.openai.com/v1/models',
  groq: 'https://api.groq.com/openai/v1/models',
}

const key_pattern = /^[A-Za-z0-9_.-]{16,512}$/

export const key_plain = (key: string) => key_pattern.test(key)
const tries_max = 3
export const check_ms = 10_000

export const voice_question = [
  'Voice: this computer hears speech on its processor, a few seconds behind.',
  '  1  Here: free, and the sound never leaves this computer (suggested)',
  '  2  OpenAI: quicker, with your OpenAI API key',
  '  3  Groq: quickest, with your Groq API key',
].join('\n')

export function voice_config_path(): string {
  const base = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const file = path.join(base, 'tldraw-sync', 'voice.toml')
  assert(path.isAbsolute(file), 'the voice file has a definite place')
  return file
}

const ear_wait_ms = 500
const rest_ms = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const socket_id = (s: { ino: bigint; ctimeNs: bigint }) => `${s.ino}:${s.ctimeNs}`
const stat_big = (file: string) => fs.statSync(file, { bigint: true, throwIfNoEntry: false })
let ear_local = ''
const ear_socket = () =>
  path.join(process.env.YINK_EAR_HOME ?? process.env.TLDRAW_SYNC_EAR_HOME ??
    path.join(os.homedir(), '.cache', 'tldraw-sync'), 'ear.sock')

function file_stamp(file: string): string | null {
  const s = fs.statSync(file, { throwIfNoEntry: false })
  return s === undefined ? null : `${s.mtimeMs}:${s.ctimeMs}:${s.ino}:${s.size}`
}

function ear_stale(): boolean {
  try {
    const s = stat_big(ear_socket()); if (s === undefined) return false
    const c = stat_big(voice_config_path())
    return c === undefined ? ear_local !== socket_id(s) : c.ctimeNs > s.ctimeNs
  } catch { return false }
}

function ear_poke(socket: string): Promise<boolean> {
  return new Promise((done) => {
    let conn: net.Socket
    try { conn = net.createConnection({ path: socket }) } catch { return done(false) }
    const timer = setTimeout(() => { conn.destroy(); done(false) }, ear_wait_ms)
    conn.on('connect', () => { clearTimeout(timer); conn.end('\n'); conn.unref(); done(true) })
      .on('error', () => { clearTimeout(timer); done(false) })
  })
}

export async function ear_settle(): Promise<void> {
  try {
    if (!ear_stale()) return
    const socket = ear_socket()
    const before = stat_big(socket)
    if (before === undefined) return
    const id = socket_id(before)
    if (!(await ear_poke(socket))) {
      const now = stat_big(socket)
      if (now !== undefined && socket_id(now) === id) fs.rmSync(socket, { force: true })
      return
    }
    const until = Date.now() + ear_wait_ms
    while (Date.now() < until) {
      const s = stat_big(socket); if (s === undefined || socket_id(s) !== id || !ear_stale()) return
      await rest_ms(20)
    }
    const s = stat_big(socket); if (s !== undefined && socket_id(s) === id) ear_local = id
  } catch {}
}

type Daemon = [number, string, string | null, boolean]

function daemon_idle(pid: number): boolean {
  try {
    const fds = `/proc/${pid}/fd`
    const links = fs.readdirSync(fds).filter((fd) => Number(fd) >= 3).map((fd) => {
      try { return fs.readlinkSync(`${fds}/${fd}`) } catch { return '' }
    })
    return links.filter((link) => link.startsWith('socket:[')).length <= 1
  } catch { return true }
}

function ear_daemons(): Daemon[] {
  if (process.platform !== 'linux') return []
  let entries: string[] = []
  try { entries = fs.readdirSync('/proc') } catch { return [] }
  const found: Daemon[] = []
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    const dir = `/proc/${entry}`
    try {
      const cmd = fs.readFileSync(`${dir}/cmdline`, 'utf8')
      if (!cmd.includes('hear.py') || !cmd.includes('--ear')) continue
      const env = fs.readFileSync(`${dir}/environ`, 'utf8').split('\0')
      const value = (name: string) =>
        env.find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1)
      const base = value('XDG_CONFIG_HOME') ?? path.join(os.homedir(), '.config')
      const config = path.join(base, 'tldraw-sync', 'voice.toml')
      found.push([Number(entry), config, file_stamp(config), daemon_idle(Number(entry))])
    } catch {}
  }
  return found
}

function ear_stop_changed(before: readonly Daemon[]): void {
  for (const [pid, config, stamp, idle] of before) {
    if (!idle || file_stamp(config) === stamp) continue
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
}

export function voice_quick_here(): boolean {
  if (process.platform === 'darwin' && process.arch === 'arm64') return true

  return spawnSync('nvidia-smi', ['-L'], { stdio: 'ignore', timeout: 5000 }).status === 0
}

export function voice_answer(text: string): Hear | null {
  const answer = text.trim().toLowerCase()

  if (answer === '' || answer === '1' || answer === 'here') return 'here'
  if (answer === '2' || answer === 'openai') return 'openai'
  if (answer === '3' || answer === 'groq') return 'groq'
  return null
}

export function voice_text(voice: Voice): string {
  const before = ear_daemons()
  queueMicrotask(() => { try { ear_stop_changed(before) } catch {} })
  const lines = [
    '# How recordings become words, for every agent on this computer: "here", free, the sound',
    '# never leaving it; or "openai" or "groq", quicker, with your key. Read when the next',
    '# recording comes. See `yink install --help`.',
    `hear = "${voice.hear}"`,
  ]

  if (voice.hear !== 'here') {
    assert(key_pattern.test(voice.key), 'a key is plain enough to write as it is')
    lines.push(`key = "${voice.key}"`)
  }

  return `${lines.join('\n')}\n`
}

export type KeyCheck = (h: Exclude<Hear, 'here'>, key: string, signal?: AbortSignal) =>
  Promise<boolean | null>

export const key_check: KeyCheck = async (hear, key, signal) => {
  try {
    const answer = await fetch(service_models[hear], {
      headers: { authorization: `Bearer ${key}` },
      signal: signal ?? AbortSignal.timeout(check_ms),
    })
    await answer.body?.cancel()
    if (answer.ok) return true
    return answer.status === 401 || answer.status === 403 ? false : null
  } catch {
    return null
  }
}

export async function voice_ask(terminal: Terminal, check: KeyCheck): Promise<Voice> {
  terminal.write(`${voice_question}\n`)
  let hear: Hear | null = null

  for (let tries = 0; tries < tries_max && hear === null; tries++) {
    terminal.write('Choose 1, 2 or 3, or press Return for 1: ')
    const line = terminal.line()
    if (line === null) return { hear: 'here' }
    hear = voice_answer(line)
  }

  if (hear === null || hear === 'here') return { hear: 'here' }

  const named = hear === 'openai' ? 'OpenAI' : 'Groq'

  for (let tries = 0; tries < tries_max; tries++) {
    terminal.write(`Paste your ${named} API key (not shown), or press Return to hear here: `)
    terminal.hidden(true)
    const line = terminal.line()
    terminal.hidden(false)
    terminal.write('\n')
    const key = line?.trim() ?? ''

    if (key === '') return { hear: 'here' }

    if (!key_pattern.test(key)) {
      terminal.write('  That is not a key: one line of letters, digits, - and _.\n')
      continue
    }

    const taken = await check(hear, key)

    if (taken === false) {
      terminal.write(`  ${named} refused that key.\n`)
      continue
    }

    if (taken === null) terminal.write(`  ${named} did not answer; the key is kept unchecked.\n`)

    return { hear, key }
  }

  return { hear: 'here' }
}

export function voice_write(file: string, voice: Voice): void {
  assert(path.isAbsolute(file), 'the voice file has a definite place')
  const name = path.basename(file)
  if (fs.existsSync(file)) throw new Error(`${name} is already written`)
  if (!config_file_write(file, voice_text(voice))) throw new Error(`${name} was not kept`)
}
