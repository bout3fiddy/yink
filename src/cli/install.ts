import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  agents_config_path,
  agents_default,
  agents_read,
  permissions_modes,
  type AgentConfig,
  type Permissions,
} from '../server/agents_config'
import { assert } from '../shared/assert'
import { sleep, which } from '../runtime/runtime'
import { data_directory, repo_root } from './board_process'
import { api_request, board_find, type ApiAnswer, type Found } from './board_client'
import { machine_headers } from './whiteboard_scope'
import { pairing_device, pairing_terminal } from '../server/pairing'
import { path_draw, path_pairing, path_status } from '../shared/constants'
import { header_board_stage } from '../shared/whiteboard'
import { https_setup } from './install_https'
import { names_client } from '../server/own_name'
import { permissions_ask, permissions_suggested } from './install_permissions'
import { terminal_open } from './install_terminal'
import {
  key_check,
  key_plain,
  voice_ask,
  voice_config_path,
  voice_quick_here,
  voice_write,
  type Voice,
} from './install_voice'
import { machine_word } from './machine_word'
import { config_folder_use, file_forced } from './context_files'
import {
  failure,
  outcome_print,
  progress_print,
  success,
  type Outcome,
  type OutputMode,
} from './output'

function say_for(mode: OutputMode): (line: string) => void {
  return mode === 'human' ? progress_print : () => {}
}

function program_which(program: string): string | null {
  const given = process.env.HOME
  const home = given !== undefined && path.isAbsolute(given) ? given : os.homedir()
  const local = path.isAbsolute(home) ? path.join(home, '.local', 'bin') : null
  const search = process.env.PATH ?? ''
  const folders = local === null
    ? search
    : search === '' ? local : `${search}${path.delimiter}${local}`
  return which(program, folders)
}

const programs_here = () => ({
  codex: program_which('codex') !== null,
  agy: program_which('agy') !== null,
})

function folder_shown(given: string): string {
  const home = os.homedir()
  const folder = path.resolve(
    given === '~' || given.startsWith('~/') ? path.join(home, given.slice(1)) : given,
  )

  if (folder === home || folder.startsWith(`${home}${path.sep}`)) {
    return `~${folder.slice(home.length)}`
  }

  return folder
}

const install_help = 'yink install --help'

function usage(message: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: install_help })
}

type InstallValues = { permissions?: string; folder?: string; voice?: string }

function args_parse(args: string[]): { values: InstallValues } | { outcome: Outcome } {
  try {
    const values = parseArgs({
      args,
      options: {
        permissions: { type: 'string' },
        folder: { type: 'string' },
        voice: { type: 'string' },
        json: { type: 'boolean' },
        quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
      strict: true,
    }).values as InstallValues
    return { values }
  } catch (error) {
    const message = (error as Error).message.replace(/\.?$/, '.')
    return { outcome: usage(message) }
  }
}

function output_mode(args: string[]): OutputMode {
  if (args.includes('--json')) return 'json'
  if (args.includes('--quiet') || args.includes('-q')) return 'quiet'
  return 'human'
}

export async function install_main(args: string[]): Promise<number> {
  const mode = output_mode(args)
  const say = say_for(mode)
  const parsed = args_parse(args)

  if ('outcome' in parsed) return outcome_print(parsed.outcome, mode)

  const values = parsed.values

  const given = (values.permissions ?? null) as Permissions | null

  if (given !== null && !permissions_modes.includes(given)) {
    const message = `--permissions is one of ${permissions_modes.join(', ')}.`
    return outcome_print(usage(message), mode)
  }

  const voice_given = voice_from(values.voice, process.env.TLDRAW_SYNC_VOICE_KEY)

  if (voice_given === 'refused') {
    const message = '--voice is here, openai or groq, a service with its key in YINK_VOICE_KEY.'
    return outcome_print(usage(message), mode)
  }

  const shown = folder_shown(values.folder ?? '~')
  const file = agents_config_path()

  const setup = fs.existsSync(file) ? 'existing' : 'first_run'

  if (setup === 'first_run') {
    const permissions = given ?? permissions_choose()
    const wrote = agents_first_write(file, permissions, shown)
    if (wrote !== null) return outcome_print(wrote, mode)
  }

  const agents = agents_read(file)

  if (!Array.isArray(agents)) return agents_refused(agents.error, file, mode)
  if (agents.length === 0) {
    return agents_refused(`${file} names no agents; delete it and rerun`, file, mode)
  }

  say(`  ✓ ${agents_line(agents, setup === 'existing' ? file : null)}`)

  for (const agent of agents) {
    const program = agent.start.split(/\s+/u)[0]!
    if (program_which(program) !== null) continue
    say(`  ! ${agent.name} needs ${program}: ${program_hint(program)}`)
  }

  await voice_install(voice_given, say)
  await https_install(say)
  say('')
  return pair_main(mode)
}

function agents_first_write(
  file: string,
  permissions: Permissions,
  shown: string,
): Outcome | null {
  const here = { ...programs_here(), transcriber: transcriber() }
  const text = agents_default(permissions, shown, here)
  const folder = path.dirname(file)
  const written = config_folder_use(file, (base) => {
    const target = path.join(base, path.basename(file))
    fs.writeFileSync(target, text, { mode: 0o600, flag: 'wx' })
    file_forced(target)
    return true
  })
  if (written === true) return null
  return failure('agents_config', `agents_config: ${file} was not written.`, {
    action: 'ask_human',
    message: `Make ${folder} writable, then run yink install again.`,
  })
}

function agents_refused(why: string, file: string, mode: OutputMode): 1 {
  const named = why.includes(file) ? why : `${file}: ${why}`
  const message = `agents_config: ${named.replace(/\.?$/, '.')}`
  outcome_print(
    failure(
      'agents_config',
      message,
      {
        action: 'ask_human',
        message: `Edit or delete ${file}, then run yink install again.`,
      },
      1,
    ),
    mode,
  )
  return 1
}

function program_hint(program: string): string {
  const name = path.basename(program)
  if (name === 'claude') {
    return 'install Claude Code, then run claude once to sign in:\n' +
      '      curl -fsSL https://claude.ai/install.sh | bash'
  }
  if (name === 'codex') return 'install it with npm i -g @openai/codex, then run codex to sign in'
  if (name === 'agy') {
    return 'install Antigravity CLI, then run agy once to sign in:\n' +
      '      curl -fsSL https://antigravity.google/cli/install.sh | bash'
  }
  return 'it is not on PATH'
}

export function agents_line(agents: readonly AgentConfig[], kept: string | null): string {
  assert(agents.length > 0, 'install writes at least Claude')
  const names = agents.map((agent) => agent.name)
  const who =
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  const ways = [...new Set(agents.map((agent) => permissions_words[agent.permissions]))]
  const kept_words = kept === null ? '' : ' (as set before)'
  return `Agents: ${who}, ${ways.join(' or ')}${kept_words}`
}

const permissions_words: Record<Permissions, string> = {
  auto: 'going ahead past a reviewer',
  ask: 'asking before each step',
  'never-ask': 'never asking',
}

export function voice_from(hear: string | undefined, key: string | undefined) {
  if (hear === undefined) return null
  if (hear === 'here') return { hear } satisfies Voice
  if ((hear === 'openai' || hear === 'groq') && key !== undefined && key_plain(key.trim())) {
    return { hear, key: key.trim() } satisfies Voice
  }
  return 'refused' as const
}

function permissions_choose(): Permissions {
  const terminal = terminal_open()

  if (terminal === null) return permissions_suggested

  try {
    return permissions_ask(terminal)
  } finally {
    terminal.close()
  }
}

async function voice_install(
  given: Voice | null,
  say: (line: string) => void,
): Promise<void> {
  if (transcriber() === null) return

  const file = voice_config_path()

  if (fs.existsSync(file)) return

  const terminal = given !== null || voice_quick_here() ? null : terminal_open()
  let voice: Voice = given ?? { hear: 'here' }

  if (terminal !== null) {
    try {
      voice = await voice_ask(terminal, key_check)
    } finally {
      terminal.close()
    }
  }

  try {
    voice_write(file, voice)
  } catch (error) {
    const why = (error as Error).message.replace(/\.?$/, '')
    const folder = path.dirname(file)
    say(`  ! Voice not saved: ${why}. Make ${folder} writable, then run yink install again`)
    return
  }
  const by = { here: `on this ${machine_word()}`, openai: 'by OpenAI', groq: 'by Groq' }[voice.hear]
  say(`  ✓ Voice is heard ${by}`)
}

async function https_install(say: (line: string) => void): Promise<void> {
  const directory = data_directory()
  const found = await board_find(directory)
  const port = found.kind === 'running' ? found.status.port : null

  await https_setup({
    directory,
    names: names_client(),
    port,
    handshake: async () => {
      const answer = await api_request(port!, `${path_status}?server=1`, null)
      const handshake = answer.kind === 'answer' ? answer.body.door : null
      return typeof handshake === 'string' ? handshake : null
    },
    wait: sleep,
    say,
  })
}

function transcriber(): string | null {
  const program = path.join(repo_root, 'tools', 'hear.py')
  const apple = os.platform() === 'darwin' && os.arch() === 'arm64'

  if ((!apple && os.platform() !== 'linux') || program_which('uv') === null) return null

  return fs.existsSync(program) ? program : null
}

function board_not_ready(found: Found): Outcome | null {
  if (found.kind === 'running') return null
  if (found.kind === 'not_responding') {
    const { pid, port } = found.state
    return failure(
      'not_responding',
      `A board process (pid ${pid}) holds port ${port} but does not answer.`,
      { action: 'ask_human', message: `Stop process ${pid}, then run yink start.` },
    )
  }
  return failure('not_running', 'The board is not running.', {
    action: 'run',
    command: 'yink start',
  })
}

function board_refused(
  answer: Extract<ApiAnswer, { kind: 'answer' }>,
  fallback: { code: string; message: string },
): Outcome {
  const code = typeof answer.body.code === 'string' && /^[a-z_]+$/.test(answer.body.code)
    ? answer.body.code
    : fallback.code
  const raw = typeof answer.body.message === 'string' && answer.body.message.length > 0
    ? answer.body.message
    : fallback.message
  const message = raw.endsWith('.') ? raw : `${raw}.`
  const next = code === 'storage_failure'
    ? { action: 'ask_human' as const, message: 'Check storage, then retry.' }
    : { action: 'ask_human' as const, message: 'Restart the board, then try again.' }
  return failure(code, message, next)
}

export async function unpair_main(mode: OutputMode = 'human'): Promise<number> {
  const found = await board_find(data_directory())
  const not_ready = board_not_ready(found)

  if (not_ready !== null) return outcome_print(not_ready, mode)
  assert(found.kind === 'running', 'a ready board is running')

  const port = found.status.port
  const answer = await api_request(port, '/api/devices/forget', '{}', machine_headers())

  if (answer.kind === 'answer' && answer.status === 200 && answer.body.code === 'forgotten') {
    return outcome_print(
      success(
        'devices_forgotten',
        'Every device is forgotten. Pair each of yours again: yink pair',
        '',
        {},
      ),
      mode,
    )
  }

  const refused = (answer.kind === 'answer' && answer.status >= 400) ||
    (answer.kind === 'unreachable' && !answer.sent)

  if (refused) {
    if (answer.kind === 'answer') {
      return outcome_print(
        board_refused(answer, {
          code: 'unpair_refused',
          message: 'The board did not forget them.',
        }),
        mode,
      )
    }
    return outcome_print(
      failure('unpair_refused', 'The board did not forget them.', {
        action: 'ask_human',
        message: 'Restart the board, then try again.',
      }),
      mode,
    )
  }

  return outcome_print(
    failure(
      'unpair_unconfirmed',
      'The board did not confirm the change, which may already be saved.',
      { action: 'ask_human', message: 'Check the paired devices before trying again.' },
    ),
    mode,
  )
}

export async function pair_main(mode: OutputMode = 'human'): Promise<number> {
  const found = await board_find(data_directory())
  const not_ready = board_not_ready(found)

  if (not_ready !== null) return outcome_print(not_ready, mode)
  assert(found.kind === 'running', 'a ready board is running')

  const answer = await api_request(found.status.port, '/api/devices/code', '{}', machine_headers())
  const code = answer.kind === 'answer' && answer.status === 200 ? answer.body.code : null

  if (typeof code !== 'string' || !/^[0-9a-f]{32}$/.test(code)) {
    const refused = answer.kind === 'answer'
      ? answer.status >= 400
      : !answer.sent
    if (refused) {
      if (answer.kind === 'answer') {
        return outcome_print(
          board_refused(answer, {
            code: 'pair_refused',
            message: 'The board did not give a pairing code.',
          }),
          mode,
        )
      }
      return outcome_print(
        failure('pair_refused', 'The board did not give a pairing code.', {
          action: 'ask_human',
          message: 'Restart the board, then try again.',
        }),
        mode,
      )
    }
    return outcome_print(
      failure(
        'pair_unconfirmed',
        'The board did not confirm the request; a code may already have been made and may ' +
          'already be saved.',
        { action: 'ask_human', message: 'Check the pairing code before trying again.' },
      ),
      mode,
    )
  }

  const home = found.status.session
  const shown = await api_request(
    found.status.port,
    home === null ? path_pairing : `${path_pairing}?session=${home}`,
    null,
    { [header_board_stage]: 'browser-qr' },
  )
  const urls = [shown.kind === 'answer' ? shown.body.url : null, found.status.draw_url]
  const reached = urls.find((url): url is string => typeof url === 'string' && URL.canParse(url))!
  const pairing = pairing_device(`${new URL(reached).origin}${path_draw}`, code)
  const human = [
    '  Scan this with your phone or tablet camera, or open the address on it, within ten',
    '  minutes. Add the page it opens to the Home Screen and the icon is paired too:',
    pairing_terminal(pairing),
    `  ${pairing.url}`,
  ].join('\n')
  return outcome_print(success('pairing', human, pairing.url, { url: pairing.url }), mode)
}
