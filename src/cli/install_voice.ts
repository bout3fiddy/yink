import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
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
  const configured = process.env.XDG_CONFIG_HOME
  const base = configured !== undefined && configured !== '' && path.isAbsolute(configured)
    ? configured
    : path.resolve(os.homedir(), '.config')
  const file = path.resolve(base, 'tldraw-sync', 'voice.toml')
  assert(path.isAbsolute(file), 'the voice file has a definite place')
  return file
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

export function voice_text(voice: Voice, documented = true): string {
  const lines = [
    ...(documented
      ? [
        '# How recordings become words, for every agent on this computer: "here", free, the sound',
        '# never leaving it; or "openai" or "groq", quicker, with your key. Read when the next',
        '# recording comes. See `yink install --help`.',
      ]
      : []),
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


function ear_cache_folder(): string {
  const folder = process.env.YINK_EAR_HOME || path.join(os.homedir(), '.cache', 'tldraw-sync')
  assert(path.isAbsolute(folder), 'the ear folder is in a definite place')
  return folder
}

function ear_socket_path(): string {
  const asked = process.env.YINK_EAR_HOME ?? process.env.TLDRAW_SYNC_EAR_HOME
  const folder = asked || path.join(os.homedir(), '.cache', 'tldraw-sync')
  assert(path.isAbsolute(folder), 'the ear socket folder is in a definite place')
  return path.join(folder, 'ear.sock')
}

function voice_choice_key(file: string): string | null {
  try {
    const resolved = fs.realpathSync(file)
    const info = fs.statSync(resolved, { bigint: true })
    return [resolved, String(info.dev), String(info.ino), String(info.size),
      String(info.mtimeNs), String(info.ctimeNs)].join('\0')
  } catch {
    return null
  }
}

function choice_seen_read(): string | null | undefined {
  try {
    const held = JSON.parse(fs.readFileSync(path.join(ear_cache_folder(), 'voice.seen'), 'utf8'))
    return typeof held === 'string' || held === null ? held : undefined
  } catch {
    return undefined
  }
}

function choice_seen_write(value: string | null): void {
  try {
    fs.mkdirSync(ear_cache_folder(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(ear_cache_folder(), 'voice.seen'), JSON.stringify(value), {
      mode: 0o600,
    })
  } catch {}
}

function choice_heat(file: string): void {
  try {
    const target = fs.realpathSync(file)
    const info = fs.statSync(target)
    const at = new Date(Math.max(Date.now(), info.mtimeMs + 1000))
    fs.utimesSync(target, at, at)
  } catch {}
}

export function ear_refresh(): void {
  const file = voice_config_path()
  const socket = fs.statSync(ear_socket_path(), {
    bigint: true,
    throwIfNoEntry: false,
  })
  const current = voice_choice_key(file)
  const held = choice_seen_read()

  if (socket === undefined) {
    if (current !== null && held !== current) choice_seen_write(current)
    return
  }
  if (held === current) return
  if (current === null) {
    choice_seen_write(null)
    return
  }
  choice_heat(file)
  choice_seen_write(voice_choice_key(file))
}
