// The agents a person can start from a board, each as they set it up once with `install`: what
// it is called, the command that starts it, whether it asks before it acts, and where it
// checks models. One file per person, `~/.config/tldraw-sync/agents.toml`; nothing here is shared.
//
//   [Claude]
//   start = "claude"
//   permissions = "never-ask"   # or "ask", or "auto"
//   folder = "~"
//
//   [ChatGPT]
//   start = "codex"
//   permissions = "never-ask"
//   folder = "~"

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { toml_parse } from '../runtime/runtime'
import type { CodexThread } from '../cli/codex_bridge'
import { file_forced, folder_forced, folder_held, temporary_remove } from '../cli/context_files'
import { model_pattern, type Effort } from '../shared/agent_models'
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

  // A program that hears a recording and prints its words, for the listener: see
  // whiteboard-listen --help. Without one, the agent hears recordings itself.
  readonly transcriber?: string

  // Background page notes and board memory only. This model never receives chat requests.
  readonly notes?: string

  // The model that draws when the agent hands it work.
  readonly drawer?: string

  // The model that does the work, as chosen on a board or written here; without one, the
  // program's own default.
  readonly model?: string

  // Per start, never saved to agents.toml.
  readonly effort?: Effort
}

export const agents_max = 8
export const agent_name_pattern = /^[A-Za-z][A-Za-z0-9 ]{0,23}$/

export function agents_config_path(): string {
  const base = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const file = path.join(base, 'tldraw-sync', 'agents.toml')
  assert(path.isAbsolute(file), 'the agents file has a definite place')
  return file
}

// The person's own words to every agent on every board, kept beside the agents file.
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
  | { readonly kind: 'text'; readonly text: string; readonly mode: number }

function config_open(file: string, flags: number): number {
  return fs.openSync(file, flags)
}

function config_close(descriptor: number): void {
  fs.closeSync(descriptor)
}

function config_file_stat(descriptor: number, file: string): fs.Stats {
  try {
    const stat = fs.fstatSync(descriptor)
    if (stat.isFile()) return stat
  } catch {}
  for (const at of [`/proc/self/fd/${descriptor}`, `/dev/fd/${descriptor}`, file]) {
    try {
      return fs.statSync(at)
    } catch {}
  }
  throw new Error(`${file} cannot be read`)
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
  let descriptor: number
  try {
    let base = directory
    try {
      const held = folder_held(folder, directory)
      if (held !== directory) {
        config_close(config_open(held, config_folder_flags & ~fs.constants.O_NOFOLLOW))
        base = held
      }
    } catch {}
    descriptor = config_open(path.join(base, path.basename(file)), config_file_flags)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' } : { kind: 'refused' }
  } finally {
    config_close(folder)
  }
  try {
    const stat = config_file_stat(descriptor, file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > bytes_max) return { kind: 'refused' }
    const text = file_config_contents(descriptor, bytes_max)
    return { kind: 'text', text, mode: stat.mode & 0o777 }
  } catch {
    return { kind: 'refused' }
  } finally {
    config_close(descriptor)
  }
}

// The person's prompt, or none: no file, an empty one, and one that cannot be read are none.
export function prompt_read(file = prompt_config_path()): string | null {
  assert(path.isAbsolute(file), 'the prompt is read from a definite place')
  const kept = file_config_read(file, config_bytes_max)
  if (kept.kind !== 'text') return null
  const text = clipped(kept.text.trim(), prompt_chars_max)
  assert([...text].length <= prompt_chars_max, 'a prompt read is bounded')
  return text === '' ? null : text
}

const home = (folder: string) =>
  folder === '~' || folder.startsWith('~/') ? path.join(os.homedir(), folder.slice(1)) : folder

// Every agent the file names, in its order, or why the file cannot be used. No file is no agents.
export function agents_read(file = agents_config_path()): AgentConfig[] | { error: string } {
  assert(path.isAbsolute(file), 'the agents file is read from a definite place')
  const kept = file_config_read(file, config_bytes_max)
  if (kept.kind === 'missing') return []
  if (kept.kind === 'refused') return { error: `Cannot read ${file}.` }

  const agents = agents_parse(kept.text)
  assert(!Array.isArray(agents) || agents.length <= agents_max, 'the agents read are few')
  return agents
}

// The first of an agent's models that is not the name of one, said as the file's error.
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

    // Older files called the background model "desk". Keep notes working without a chat desk.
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

// The program an agent starts with decides how the host talks to it: Codex through its app
// server, on the person's ChatGPT plan; Antigravity's agy through its stream-json, on the
// person's Google sign-in; anything else as Claude Code.
export function agent_speaks(agent: AgentConfig): 'claude' | 'codex' | 'agy' {
  const program = path.basename(agent.start.split(/\s+/u)[0]!)
  assert(program !== '', 'a command has a program')
  return program === 'codex' ? 'codex' : program === 'agy' ? 'agy' : 'claude'
}

// Antigravity's own command, as the person runs it, then how the host talks to it: lines of
// JSON each way. Headless agy cannot ask the person, so how it asks is set here: never, as it
// decides, or (ask) as its default, which refuses what it would have asked about.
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

// The drawer on Antigravity: the fast model that only draws, asking as its agent does.
export function agy_drawer_argv(agent: AgentConfig): string[] {
  assert(agent.drawer !== undefined, 'only an agent with a drawer starts one')
  assert(agent_speaks(agent) === 'agy', 'this drawer is agy')
  return agy_argv({ ...agent, model: agent.drawer })
}

// How an agent asks before it acts: never, through the board, or as it decides.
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

// Claude Code records what an agent was told when it first started, and says that again each time
// it is resumed, whatever it is told by then: one that slept through an update never heard of it.
// From this version on it can be told anew. An older one refuses to start with the option.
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

// The version of the person's own Claude Code, as it says; nothing where it does not say.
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

// Claude Code's own command, as the person runs it, then how the host talks to it, then how it
// asks: never, through the board, or as it decides. It may also read and write the folders
// named, beside the one it starts in.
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

// The person's own command, then how the host talks to it: lines of JSON each way.
function stream_argv(words: readonly string[]): string[] {
  assert(words.length > 0 && words[0] !== '', 'a command has a program')
  const argv = [...words, '-p', '--input-format', 'stream-json']
  assert(argv[0] === words[0], "the program is the person's own")
  return [...argv, '--output-format', 'stream-json', '--verbose']
}

// Claude Code started only to say which models it offers: none of the person's own tools
// (MCP servers) started, and nothing kept of it.
export function claude_models_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'claude', 'only Claude Code is asked this way')
  const words = agent.start.split(/\s+/u)
  const argv = [...stream_argv(words), '--no-session-persistence', '--strict-mcp-config']
  assert(argv[0] === words[0], "the program is the person's own")
  return argv
}

// The drawer: the same command on a small model, with the tools drawing takes (commands and
// files, so it can run the board's commands and write a part) and none of the person's own
// (MCP servers). It asks before it acts as its agent does, and keeps nothing between starts.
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

// One run of the notes model that is given words and answers in words,
// with no tools at all, none of the person's own, and nothing kept of it.
export function note_argv(agent: AgentConfig): string[] {
  assert(agent.notes !== undefined, 'a notes model is set')
  assert(agent_speaks(agent) === 'claude', 'notes are written by Claude Code')
  const words = agent.start.split(/\s+/u)
  const argv = [...words, '-p', '--model', agent.notes, '--tools', '', '--strict-mcp-config']
  assert(!argv.includes('--dangerously-skip-permissions'), 'a note never skips asking')
  return [...argv, '--no-session-persistence', '--output-format', 'text']
}

// A single reply on stdin/stdout. Only the host may write the result. Codex receives
// the file once as data, without loading it as project instructions or starting user tools.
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

// Codex's own command, as the person runs it, serving the host instead of a terminal.
export function codex_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'codex', 'only Codex has an app server')
  return [...agent.start.split(/\s+/u), 'app-server']
}

// How Codex asks, for each way of asking: never, with nothing walled off, as the person's
// `--dangerously-bypass-approvals-and-sandbox`; past its own reviewer first, as the person's
// `--approve-for-me`, as Claude's auto mode is; or before anything not known safe.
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

// The drawer on Codex: its fast model, quickly, asking as its agent does, and keeping no history.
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

// What install writes when there is no file yet: Claude, and ChatGPT when Codex is here, each
// asking first unless told otherwise, and hearing recordings with the transcriber if there is one.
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

// A table's header, [Name] or ["Name"], read for the name it opens.
const header_pattern = /^\s*\[\s*(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/u

const header_name = (line: string) => {
  const found = header_pattern.exec(line)
  return found === null ? null : (found[1] ?? found[2] ?? found[3])!
}

// The agents file with one line of one agent's table set, as the person would have written it:
// that line changed, or added after the table's last line, and every other line as it was. Null
// when the file does not read back the same but for that one value, so that a file laid out in
// a way not foreseen here is never rewritten.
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

// How an agent asks, set as install writes it, with the other ways beside it.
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

// The agents file changed and kept. False when it cannot be read, written, or safely changed.
function agents_save(file: string, change: (text: string) => string | null): boolean {
  assert(path.isAbsolute(file), 'the agents file is written in a definite place')

  try {
    const kept = file_config_read(file, config_bytes_max)
    if (kept.kind !== 'text') return false
    const changed = change(kept.text)

    if (changed === null) return false

    if (changed === kept.text) return true

    assert(Array.isArray(agents_parse(changed)), 'what is written reads as agents')

    // Written whole beside it, then moved over it, so a reader never sees half a file.
    const temporary = `${file}.${randomBytes(8).toString('hex')}.set`
    try {
      fs.writeFileSync(temporary, changed, { mode: kept.mode, flag: 'wx' })
      file_forced(temporary)
      fs.renameSync(temporary, file)
      folder_forced(path.dirname(file))
    } finally {
      temporary_remove(temporary)
    }
    return true
  } catch {
    return false
  }
}

// The agent's model kept in the agents file for its next start. False when the file cannot be
// read, written, or safely changed: the agent still starts with the model, only not kept.
export function agents_model_save(name: string, model: string, file = agents_config_path()) {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(model_pattern.test(model), 'a model is named')
  return agents_save(file, (text) => agents_model_set(text, name, model))
}

// How the agent asks, kept in the agents file for its next start, as chosen in Settings.
export function agents_permissions_save(
  name: string,
  permissions: Permissions,
  file = agents_config_path(),
) {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  return agents_save(file, (text) => agents_permissions_set(text, name, permissions))
}
