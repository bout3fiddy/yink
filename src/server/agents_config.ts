import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { toml_parse } from '../runtime/runtime'
import type { CodexThread } from '../cli/codex_bridge'
import {
  config_folder_use,
  file_forced,
  folder_resolve,
  temps_swept,
  temporary_remove,
} from '../cli/context_files'
import { model_pattern, type Effort } from '../shared/agent_models'
import { unplain_pattern } from '../shared/multiplayer'
import { clipped } from '../shared/run_outcome'
import {
  config_bytes_max,
  config_file_flags,
  config_folder_flags,
  file_config_contents,
} from './storage'

export const permissions_modes = ['ask', 'auto', 'never-ask'] as const
export type Permissions = (typeof permissions_modes)[number]

export type AgentConfig = {
  readonly name: string
  readonly start: string
  readonly permissions: Permissions
  readonly folder: string

  readonly transcriber?: string

  readonly notes?: string

  readonly drawer?: string

  readonly model?: string

  readonly effort?: Effort
}

export const agents_max = 8
export const agent_name_pattern = /^[A-Za-z][A-Za-z0-9 ]{0,23}$/

export function agents_config_path(): string {
  const configured = process.env.XDG_CONFIG_HOME
  const base = configured !== undefined && configured !== '' && path.isAbsolute(configured)
    ? configured
    : path.join(os.homedir(), '.config')
  const file = path.resolve(base, 'tldraw-sync', 'agents.toml')
  assert(path.isAbsolute(file), 'the agents file has a definite place')
  return file
}

export const prompt_chars_max = 8000

export function prompt_config_path(): string {
  const file = path.join(path.dirname(agents_config_path()), 'prompt.md')
  assert(path.isAbsolute(file), 'the prompt file has a definite place')
  assert(path.dirname(file) === path.dirname(agents_config_path()), 'beside the agents file')
  return file
}

type ConfigText =
  | { readonly kind: 'missing' }
  | { readonly kind: 'refused' }
  | {
      readonly kind: 'text'
      readonly text: string
      readonly mode: number
      readonly stamp: string
    }

function config_open(file: string, flags: number): number {
  return fs.openSync(file, flags)
}

function config_close(descriptor: number): void {
  fs.closeSync(descriptor)
}

function config_stat(descriptor: number | null, file: string): fs.Stats {
  const at = [`/proc/self/fd/${descriptor}`, `/dev/fd/${descriptor}`, file]

  if (descriptor !== null) {
    try {
      const stat = fs.fstatSync(descriptor)
      if (stat.isFile() || stat.isDirectory()) return stat
    } catch {}
  }
  for (const one of at) {
    try {
      const stat = fs.statSync(one)
      if (stat.isFile() || stat.isDirectory()) return stat
    } catch {}
  }
  throw new Error(`${file} cannot be read`)
}

function config_folder_private(stat: fs.Stats, directory: string): boolean {
  assert(stat.isDirectory(), 'a setting folder is a folder')
  const sticky_root = stat.uid === 0 && (stat.mode & 0o1000) !== 0
  if ((stat.mode & 0o022) !== 0 && !sticky_root) return false
  const uid = process.getuid?.()
  if (uid === undefined || stat.uid === uid) return true
  try {
    const parent = config_stat(null, path.dirname(directory))
    return parent.isDirectory() && parent.uid === stat.uid
  } catch {
    return false
  }
}

function config_file_private(stat: fs.Stats, folder: fs.Stats): boolean {
  assert(stat.isFile(), 'a setting is an ordinary file')
  const uid = process.getuid?.()
  const owned = uid === undefined || stat.uid === uid || stat.uid === folder.uid
  return owned && (stat.mode & 0o022) === 0
}

export function file_config_read(file: string, bytes_max: number): ConfigText {
  assert(path.isAbsolute(file), 'a setting is read from a definite place')
  assert(bytes_max > 0 && bytes_max <= config_bytes_max, 'a setting read is bounded')
  const directory = path.dirname(file)
  let folder: number
  try {
    folder = config_open(directory, config_folder_flags)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' } : { kind: 'refused' }
  }
  let folder_stat: fs.Stats | null = null
  let descriptor: number
  try {
    folder_stat = config_stat(folder, directory)
    if (!config_folder_private(folder_stat, directory)) return { kind: 'refused' }
    const held = folder_resolve(folder, directory)
    if (held === null) return { kind: 'refused' }
    temps_swept(held, (base) => base === path.basename(file))
    descriptor = config_open(path.join(held, path.basename(file)), config_file_flags)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' } : { kind: 'refused' }
  } finally {
    config_close(folder)
  }
  assert(folder_stat !== null, 'the config folder was checked')
  try {
    const stat = config_stat(descriptor, file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > bytes_max) return { kind: 'refused' }
    if (!config_file_private(stat, folder_stat)) return { kind: 'refused' }
    const text = file_config_contents(descriptor, bytes_max)
    const stamp = `${stat.dev}:${stat.ino}:${stat.size}`
    return { kind: 'text', text, mode: stat.mode & 0o777, stamp }
  } catch {
    return { kind: 'refused' }
  } finally {
    config_close(descriptor)
  }
}

export function prompt_read(file = prompt_config_path()): string | null {
  assert(path.isAbsolute(file), 'the prompt is read from a definite place')
  const kept = file_config_read(file, config_bytes_max)
  if (kept.kind !== 'text') return null
  if (unplain_pattern.test(kept.text) || kept.text.includes('\ufffd')) return null
  const text = clipped(kept.text.trim(), prompt_chars_max)
  assert([...text].length <= prompt_chars_max, 'a prompt read is bounded')
  return text === '' ? null : text
}

const home = (folder: string) =>
  folder === '~' || folder.startsWith('~/') ? path.join(os.homedir(), folder.slice(1)) : folder

export function agents_read(file = agents_config_path()): AgentConfig[] | { error: string } {
  assert(path.isAbsolute(file), 'the agents file is read from a definite place')
  const kept = file_config_read(file, config_bytes_max)
  if (kept.kind === 'missing') return []
  if (kept.kind === 'refused') return { error: `Cannot read ${file}.` }

  const agents = agents_parse(kept.text)
  assert(!Array.isArray(agents) || agents.length <= agents_max, 'the agents read are few')
  return agents
}

function model_unnamed(name: string, models: Record<string, unknown>): { error: string } | null {
  assert(agent_name_pattern.test(name), 'an agent is named')

  for (const [key, value] of Object.entries(models)) {
    if (value === undefined || (typeof value === 'string' && model_pattern.test(value))) continue

    const such = key === 'model' ? 'fable' : key === 'drawer' ? 'sonnet' : 'haiku'
    return { error: `[${name}] ${key} is the name of a model, such as "${such}".` }
  }

  return null
}

export function agents_parse(text: string): AgentConfig[] | { error: string } {
  let parsed: Record<string, unknown>

  try {
    parsed = toml_parse(text)
  } catch {
    return { error: 'The agents file is not TOML.' }
  }

  const agents: AgentConfig[] = []

  for (const [name, value] of Object.entries(parsed)) {
    if (!agent_name_pattern.test(name)) return { error: `"${name}" is not a name to show.` }

    const entry = value as Record<string, unknown> | null

    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `[${name}] is not a table.` }
    }

    const { start, permissions = 'ask', folder = '~', transcriber, drawer, model } = entry
    const { notes = entry.desk } = entry

    if (typeof start !== 'string' || start.trim() === '') {
      return { error: `[${name}] needs start, the command that starts it.` }
    }

    if (!permissions_modes.includes(permissions as Permissions)) {
      return { error: `[${name}] permissions is one of ${permissions_modes.join(', ')}.` }
    }

    if (typeof folder !== 'string' || !path.isAbsolute(home(folder))) {
      return { error: `[${name}] folder is a full path or starts with ~.` }
    }

    if (transcriber !== undefined && (typeof transcriber !== 'string' || transcriber === '')) {
      return { error: `[${name}] transcriber is the path of a program.` }
    }

    const unnamed = model_unnamed(name, { notes, drawer, model })

    if (unnamed !== null) return unnamed

    agents.push({
      name,
      start: start.trim(),
      permissions: permissions as Permissions,
      folder,
      ...(transcriber !== undefined && { transcriber: home(transcriber) }),
      ...(typeof notes === 'string' && { notes }),
      ...(typeof drawer === 'string' && { drawer }),
      ...(typeof model === 'string' && { model }),
    })
  }

  if (agents.length > agents_max) return { error: `Name up to ${agents_max} agents.` }

  assert(
    agents.every((agent) => agent.start !== ''),
    'every agent has a command',
  )
  assert(new Set(agents.map((a) => a.name)).size === agents.length, 'each name is one agent')
  assert(agents.length === Object.keys(parsed).length, 'every table is read as an agent')
  return agents
}

export function agent_folder(agent: AgentConfig): string {
  const folder = home(agent.folder)
  assert(path.isAbsolute(folder), 'an agent works in a definite folder')
  return folder
}

export function agent_speaks(agent: AgentConfig): 'claude' | 'codex' | 'agy' {
  const program = path.basename(agent.start.split(/\s+/u)[0]!)
  assert(program !== '', 'a command has a program')
  return program === 'codex' ? 'codex' : program === 'agy' ? 'agy' : 'claude'
}

export function agy_argv(agent: AgentConfig, conversation?: string): string[] {
  assert(agent_speaks(agent) === 'agy', 'only agy is started this way')
  assert(
    conversation === undefined || (conversation !== '' && !conversation.startsWith('-')),
    'a conversation id is named, never an option',
  )
  const words = agent.start.split(/\s+/u)
  const asking =
    agent.permissions === 'never-ask'
      ? ['--dangerously-skip-permissions']
      : ['--mode', agent.permissions === 'auto' ? 'auto' : 'default']
  const model = agent.model === undefined ? [] : ['--model', agent.model]
  const resumed = conversation === undefined ? [] : ['--conversation', conversation]
  const argv = [...words, '--input-format', 'stream-json', '--output-format', 'stream-json']
  assert(argv[0] === words[0], "the program is the person's own")
  const skips = asking.includes('--dangerously-skip-permissions')
  assert(skips === (agent.permissions === 'never-ask'), 'it skips asking only when told to')
  return [...argv, ...model, ...resumed, ...asking]
}

export function agy_drawer_argv(agent: AgentConfig): string[] {
  assert(agent.drawer !== undefined, 'only an agent with a drawer starts one')
  assert(agent_speaks(agent) === 'agy', 'this drawer is agy')
  return agy_argv({ ...agent, model: agent.drawer })
}

function asking_argv(agent: AgentConfig): string[] {
  assert(permissions_modes.includes(agent.permissions), 'a known way of asking')
  assert(!/--(dangerously-skip-permissions|permission-mode)\b/u.test(agent.start), 'asked once')
  return agent.permissions === 'never-ask'
    ? ['--dangerously-skip-permissions']
    : [
        '--permission-mode',
        agent.permissions === 'auto' ? 'auto' : 'default',
        '--permission-prompt-tool',
        'stdio',
      ]
}

const told_anew_from = [2, 1, 267] as const

export function claude_told_anew(version: string): boolean {
  const said = /^(\d+)\.(\d+)\.(\d+)\b/u.exec(version.trim())
  if (said === null) return false

  const numbers = said.slice(1).map(Number)
  assert(numbers.length === told_anew_from.length, 'a version has three numbers')
  const at = numbers.findIndex((number, index) => number !== told_anew_from[index])
  assert(at >= -1 && at < numbers.length, 'they part at one of them, or nowhere')
  return at < 0 || numbers[at]! > told_anew_from[at]!
}

export function claude_version(agent: AgentConfig, cwd: string): string {
  assert(agent_speaks(agent) === 'claude', 'only Claude Code is asked this way')
  const [program, ...words] = agent.start.split(/\s+/u)
  assert(program !== undefined && program !== '', 'a command has a program')
  const said = spawnSync(program, [...words, '--version'], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: version_ms_max,
  })
  return said.status === 0 ? said.stdout : ''
}
const version_ms_max = 5000

export function claude_argv(
  agent: AgentConfig,
  system: string,
  folders: readonly string[] = [],
  resume?: string,
  told_anew = false,
): string[] {
  const words = agent.start.split(/\s+/u)
  assert(words.length > 0 && words[0] !== '', 'a command has a program')
  assert(
    resume === undefined || (resume !== '' && !resume.startsWith('-')),
    'a resumed session id is named, never an option',
  )
  const asking = asking_argv(agent)
  const model = agent.model === undefined ? [] : ['--model', agent.model]
  const anew = told_anew ? ['--system-prompt-snapshot', 'off'] : []
  const resumed = resume === undefined ? [] : ['--resume', resume, ...anew]
  const added = folders.flatMap((folder) => ['--add-dir', folder])
  const argv = [
    ...stream_argv(words),
    '--replay-user-messages',
    ...resumed,
    ...model,
    ...(agent.effort === undefined ? [] : ['--effort', agent.effort]),
    ...added,
    ...asking,
  ]
  const skips = argv.includes('--dangerously-skip-permissions')
  assert(skips === (agent.permissions === 'never-ask'), 'it skips asking only when told to')
  return [...argv, '--append-system-prompt', system]
}

function stream_argv(words: readonly string[]): string[] {
  assert(words.length > 0 && words[0] !== '', 'a command has a program')
  const argv = [...words, '-p', '--input-format', 'stream-json']
  assert(argv[0] === words[0], "the program is the person's own")
  return [...argv, '--output-format', 'stream-json', '--verbose']
}

export function claude_models_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'claude', 'only Claude Code is asked this way')
  const words = agent.start.split(/\s+/u)
  const argv = [...stream_argv(words), '--no-session-persistence', '--strict-mcp-config']
  assert(argv[0] === words[0], "the program is the person's own")
  return argv
}

export const drawer_tools = 'Bash,Read,Write,Edit,Glob,Grep'

export function drawer_argv(
  agent: AgentConfig,
  system: string,
  folders: readonly string[] = [],
): string[] {
  assert(agent.drawer !== undefined, 'only an agent with a drawer starts one')
  assert(agent_speaks(agent) === 'claude', 'the drawer is Claude Code')
  const words = agent.start.split(/\s+/u)
  const argv = [
    ...stream_argv(words),
    '--model',
    agent.drawer,
    ...folders.flatMap((folder) => ['--add-dir', folder]),
    '--tools',
    drawer_tools,
    '--strict-mcp-config',
    ...asking_argv(agent),
    '--no-session-persistence',
  ]
  const skips = argv.includes('--dangerously-skip-permissions')
  assert(skips === (agent.permissions === 'never-ask'), 'it skips asking only when told to')
  return [...argv, '--append-system-prompt', system]
}

export function note_argv(agent: AgentConfig): string[] {
  assert(agent.notes !== undefined, 'a notes model is set')
  assert(agent_speaks(agent) === 'claude', 'notes are written by Claude Code')
  const words = agent.start.split(/\s+/u)
  const argv = [...words, '-p', '--model', agent.notes, '--tools', '', '--strict-mcp-config']
  assert(!argv.includes('--dangerously-skip-permissions'), 'a note never skips asking')
  return [...argv, '--no-session-persistence', '--output-format', 'text']
}

export function tidy_argv(agent: AgentConfig): string[] {
  assert(agent.notes !== undefined, 'a notes model is set')
  if (agent_speaks(agent) === 'claude') return note_argv(agent)

  assert(agent_speaks(agent) === 'codex', 'only Claude and Codex write notes')
  return [
    ...agent.start.split(/\s+/u),
    'exec',
    '--model', agent.notes,
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '--sandbox', 'read-only',
    '-c', 'project_doc_max_bytes=0',
    '-c', 'features.shell_tool=false',
    '-c', 'features.apps=false',
    '-c', 'features.memories=false',
    '-c', 'web_search="disabled"',
    '-c', 'model_reasoning_effort="low"',
    '-',
  ]
}

export function codex_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'codex', 'only Codex has an app server')
  return [...agent.start.split(/\s+/u), 'app-server']
}

const codex_asking = {
  'never-ask': { approval: 'never', sandbox: 'danger-full-access' },
  auto: { approval: 'on-request', sandbox: 'workspace-write', reviewer: 'auto_review' },
  ask: { approval: 'untrusted', sandbox: 'workspace-write' },
} as const satisfies Record<Permissions, Pick<CodexThread, 'approval' | 'sandbox' | 'reviewer'>>

export function codex_thread(
  agent: AgentConfig,
  instructions: string,
  cwd = agent_folder(agent),
  resume?: string,
): CodexThread {
  assert(path.isAbsolute(cwd), 'Codex works in a definite folder')
  assert(resume === undefined || resume !== '', 'a resumed thread id is non-empty')
  const asking = codex_asking[agent.permissions]
  const model = agent.model === undefined ? {} : { model: agent.model }
  const resumed = resume === undefined ? {} : { resume }
  const effort = agent.effort === undefined ? {} : { effort: agent.effort }
  const thread = { cwd, instructions, ...asking, ...model, ...effort, ...resumed }
  assert(
    (thread.approval === 'never') === (agent.permissions === 'never-ask'),
    'it skips asking only when told to',
  )
  return thread
}

export function codex_drawer_thread(
  agent: AgentConfig,
  instructions: string,
  cwd = agent_folder(agent),
): CodexThread {
  assert(agent.drawer !== undefined, 'only an agent with a drawer starts one')
  assert(path.isAbsolute(cwd), 'the drawer works in a definite folder')
  const asking = codex_asking[agent.permissions]
  assert(
    (asking.approval === 'never') === (agent.permissions === 'never-ask'),
    'it skips asking only when told to',
  )
  return { cwd, instructions, ...asking, model: agent.drawer, effort: 'low', ephemeral: true }
}

export function agents_default(
  permissions: Permissions,
  folder: string,
  here: { codex: boolean; agy?: boolean; transcriber: string | null },
): string {
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  const others = permissions_modes.filter((mode) => mode !== permissions)
  const shared = [
    `permissions = "${permissions}"   # or ${others.map((mode) => `"${mode}"`).join(', or ')}`,
    `folder = ${JSON.stringify(folder)}`,
    ...(here.transcriber === null ? [] : [`transcriber = ${JSON.stringify(here.transcriber)}`]),
  ]
  const chatgpt = ['', '[ChatGPT]', 'start = "codex"', ...shared]
  const antigravity = ['', '[Antigravity]', 'start = "agy"', ...shared]
  const text = [
    '# The agents you can start from a board. See `yink install --help`.',
    '',
    '[Claude]',
    'start = "claude"',
    ...shared,
    'notes = "haiku"   # keeps page notes and board memory while idle',
    'drawer = "sonnet"   # draws what Claude hands it',
    ...(here.codex ? chatgpt : []),
    ...(here.agy === true ? antigravity : []),
    '',
  ].join('\n')
  const agents = agents_parse(text)
  const count = 1 + (here.codex ? 1 : 0) + (here.agy === true ? 1 : 0)
  assert(Array.isArray(agents) && agents.length === count, 'it reads back')
  assert(
    agents.every((agent) => agent.permissions === permissions),
    'they ask as chosen',
  )
  return text
}

const header_pattern = /^\s*\[\s*(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/u

const header_name = (line: string) => {
  const found = header_pattern.exec(line)
  return found === null ? null : (found[1] ?? found[2] ?? found[3])!
}

function agents_line_set(
  text: string,
  name: string,
  key: 'model' | 'permissions',
  value: string,
  said: string,
): string | null {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(said.startsWith(`${key} = "${value}"`), 'the line says the value')
  const before = agents_parse(text)

  if (!Array.isArray(before) || !before.some((agent) => agent.name === name)) return null

  const lines = text.split('\n')
  const first = lines.findIndex((line) => header_name(line) === name)

  if (first < 0) return null

  const next = lines.findIndex((line, at) => at > first && /^\s*\[/u.test(line))
  const end = next < 0 ? lines.length : next
  assert(end > first, 'a table ends after its header')
  const written = new RegExp(`^\\s*${key}\\s*=`, 'u')
  const at = lines.findIndex((line, at) => at > first && at < end && written.test(line))

  if (at >= 0) {
    lines[at] = said
  } else {
    let last = end - 1

    while (last > first && lines[last]!.trim() === '') last--

    lines.splice(last + 1, 0, said)
  }

  const changed = lines.join('\n')
  const after = agents_parse(changed)
  const plain = (agent: AgentConfig) => JSON.stringify({ ...agent, [key]: undefined })
  const same =
    Array.isArray(after) &&
    after.length === before.length &&
    after.every((agent, index) => {
      const was = before[index]!
      const now = agent.name === name ? value : was[key]
      return plain(agent) === plain(was) && agent[key] === now
    })

  if (!same) return null

  assert(changed.includes(said), 'the line is written')
  return changed
}

export function agents_model_set(text: string, name: string, model: string): string | null {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(model_pattern.test(model), 'a model is named')
  const said = `model = "${model}"   # does the work; chosen on a board`
  return agents_line_set(text, name, 'model', model, said)
}

export function agents_permissions_set(
  text: string,
  name: string,
  permissions: Permissions,
): string | null {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  const others = permissions_modes.filter((mode) => mode !== permissions)
  const said = `permissions = "${permissions}"   # or ${others.map((m) => `"${m}"`).join(', or ')}`
  return agents_line_set(text, name, 'permissions', permissions, said)
}

function agents_save(file: string, change: (text: string) => string | null): boolean {
  assert(path.isAbsolute(file), 'the agents file is written in a definite place')

  try {
    const kept = file_config_read(file, config_bytes_max)
    if (kept.kind !== 'text') return false
    const changed = change(kept.text)

    if (changed === null) return false

    if (changed === kept.text) return true

    assert(Array.isArray(agents_parse(changed)), 'what is written reads as agents')

    const written = config_folder_use(file, (base) => {
      const temporary = path.join(
        base,
        `${path.basename(file)}.${randomBytes(8).toString('hex')}.tmp`,
      )
      try {
        fs.writeFileSync(temporary, changed, { mode: kept.mode, flag: 'wx' })
        file_forced(temporary)
        fs.renameSync(temporary, path.join(base, path.basename(file)))
        return true
      } finally {
        temporary_remove(temporary)
      }
    })
    return written === true
  } catch {
    return false
  }
}

export function agents_model_save(name: string, model: string, file = agents_config_path()) {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(model_pattern.test(model), 'a model is named')
  return agents_save(file, (text) => agents_model_set(text, name, model))
}

export function agents_permissions_save(
  name: string,
  permissions: Permissions,
  file = agents_config_path(),
) {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  return agents_save(file, (text) => agents_permissions_set(text, name, permissions))
}
