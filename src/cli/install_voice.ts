import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { toml_parse } from '../runtime/runtime'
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

function toml_basic_value(raw: string): string {
  return raw.replace(
    /\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(.))/gu,
    (_, four: string | undefined, eight: string | undefined, simple: string) => {
      if (four !== undefined) return String.fromCharCode(parseInt(four, 16))
      if (eight !== undefined) return String.fromCodePoint(parseInt(eight, 16))
      const escapes: Record<string, string> = {
        b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\',
      }
      return escapes[simple] ?? simple
    },
  )
}

function toml_string_end(text: string, at: number): number {
  const quote = text[at]!
  const triple = text.slice(at, at + 3) === quote.repeat(3)
  for (let index = at + (triple ? 3 : 1); index < text.length; index += 1) {
    const char = text[index]!
    if (char === '\\' && quote === '"') index += 1
    else if (char === quote) {
      if (!triple) return index + 1
      let end = index
      while (text[end] === quote) end += 1
      if (end - index >= 3) return end
      index = end - 1
    }
  }
  return -1
}

function toml_key_name(text: string, at: number): { name: string | null; end: number } | null {
  let index = at
  let name: string | null = null
  let dotted = false
  for (;;) {
    while (text[index] === ' ' || text[index] === '\t') index += 1
    const quote = text[index]
    if (quote === '"' || quote === "'") {
      const end = toml_string_end(text, index)
      if (end < 0) return null
      const raw = text.slice(index + 1, end - 1)
      name = quote === '"' ? toml_basic_value(raw) : raw
      index = end
    } else {
      const match = /^[A-Za-z0-9_-]+/u.exec(text.slice(index))
      if (match === null) return null
      name = match[0]
      index += name.length
    }
    while (text[index] === ' ' || text[index] === '\t') index += 1
    if (text[index] !== '.') return { name: dotted ? null : name, end: index }
    dotted = true
    index += 1
  }
}

function toml_value_end(text: string, at: number): { end: number; next: number } | null {
  let index = at
  let depth = 0
  let end = at
  while (index < text.length) {
    const char = text[index]!
    if (char === '"' || char === "'") {
      const closed = toml_string_end(text, index)
      if (closed < 0) return null
      index = closed
      end = index
      continue
    }
    if ('[{]}'.includes(char)) depth += char === '[' || char === '{' ? 1 : -1
    if (char === '#') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if ((char === '\n' || char === '\r') && depth === 0) break
    if (!/\s/u.test(char)) end = index + 1
    index += 1
  }
  return { end, next: index }
}

type VoicePair = readonly [string | null, number, number, number, number]

function toml_root_pairs(text: string): { pairs: VoicePair[]; root_end: number } {
  const pairs: VoicePair[] = []
  let at = 0
  while (at < text.length) {
    const char = text[at]!
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') { at += 1; continue }
    if (char === '#') { while (at < text.length && text[at] !== '\n') at += 1; continue }
    if (char === '[') return { pairs, root_end: text.lastIndexOf('\n', at - 1) + 1 }
    const key = toml_key_name(text, at)
    if (key === null) break
    let index = key.end
    while (text[index] === ' ' || text[index] === '\t') index += 1
    if (text[index] !== '=') break
    index += 1
    while (text[index] === ' ' || text[index] === '\t') index += 1
    const value = toml_value_end(text, index)
    if (value === null) break
    let next = value.end
    while (text[next] === ' ' || text[next] === '\t') next += 1
    if (text[next] === '#') while (next < text.length && text[next] !== '\n') next += 1
    if (text[next] === '\r') next += 1
    if (text[next] === '\n') next += 1
    const line = text.lastIndexOf('\n', at - 1) + 1
    pairs.push([key.name, line, index, value.end, next])
    at = next
  }
  return { pairs, root_end: text.length }
}

function voice_pair_set(text: string, name: 'hear' | 'key', value: string | null): string {
  const scan = toml_root_pairs(text)
  const pair = scan.pairs.find((known) => known[0] === name)
  if (value === null) {
    return pair === undefined ? text : text.slice(0, pair[1]) + text.slice(pair[4])
  }
  const quoted = `"${value}"`
  if (pair !== undefined) return text.slice(0, pair[2]) + quoted + text.slice(pair[3])
  const hear = scan.pairs.find((known) => known[0] === 'hear')
  const at = name === 'key' && hear !== undefined ? hear[4] : scan.root_end
  const before = text.slice(0, at)
  const lead = before === '' || before.endsWith('\n') ? '' : '\n'
  return `${before}${lead}${name} = ${quoted}\n${text.slice(at)}`
}

export function voice_with_options(text: string, voice: Voice): string | null {
  let changed = text
  if (voice.hear === 'here') {
    changed = voice_pair_set(changed, 'key', null)
    changed = voice_pair_set(changed, 'hear', voice.hear)
  } else {
    assert(key_pattern.test(voice.key), 'a key is plain enough to write as it is')
    changed = voice_pair_set(changed, 'hear', voice.hear)
    changed = voice_pair_set(changed, 'key', voice.key)
  }
  let parsed: Record<string, unknown>
  try {
    parsed = toml_parse(changed)
  } catch {
    return null
  }
  const wanted = parsed.hear === voice.hear &&
    (voice.hear === 'here' ? parsed.key === undefined : parsed.key === voice.key)
  return wanted ? changed : null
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

  if (terminal.hidden(true) === false) {
    terminal.write(`  This terminal cannot hide a key; hearing here instead.\n`)
    return { hear: 'here' }
  }

  try {
    for (let tries = 0; tries < tries_max; tries++) {
      terminal.write(`Paste your ${named} API key (not shown), or press Return to hear here: `)
      const line = terminal.line()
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

      if (taken === null) {
        terminal.write(`  ${named} did not answer; the key is kept unchecked.\n`)
      }

      return { hear, key }
    }
  } finally {
    terminal.hidden(false)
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
