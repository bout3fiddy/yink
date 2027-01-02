import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import package_json from '../../package.json'
import {
  agents_chars_max,
  file_forced,
  folder_bare,
  folder_find,
  folder_forced,
  temporary_remove,
} from '../cli/board_context'
import {
  config_file_write,
  config_folder_use,
  folder_use_outer,
  temps_swept,
} from '../cli/context_files'
import {
  key_check,
  key_plain,
  voice_config_path,
  voice_text,
  voice_with_options,
  type Hear,
  check_ms,
  type KeyCheck,
  type Voice,
} from '../cli/install_voice'
import { toml_parse } from '../runtime/runtime'
import type { Time } from '../shared/time'
import { assert, AssertionError } from '../shared/assert'
import { about_of } from '../shared/board_about'
import { board_id_pattern } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import { unplain_pattern } from '../shared/multiplayer'
import {
  agents_config_path,
  agents_max,
  agents_permissions_save,
  agents_read,
  file_config_read,
  permissions_modes,
  prompt_chars_max,
  prompt_config_path,
  prompt_read,
} from './agents_config'
import { config_bytes_max, file_config_link } from './storage'
import type { BoardRegistry } from './board_registry'
import { HomeFileBroken, type HomeFile } from './home_file'
import {
  body_discard, body_read, body_revoked, body_timeout, body_wait, json_error, lookup_error,
} from './http_body'
import { json_no_store } from './http_sessions'

export const path_settings = '/api/settings'
const path_prompt = '/api/settings/prompt'
const path_agent = '/api/settings/agent'
const path_voice = '/api/settings/voice'
const path_voice_keep = '/api/settings/voice-keep'
export const path_board_prompt = '/api/board/prompt'
const paths_setting = [path_prompt, path_agent, path_voice, path_voice_keep]
export const settings_paths = [path_settings, ...paths_setting, path_board_prompt]

export const settings_request_size_bytes_max = 64 * 1024
const hears: readonly Hear[] = ['here', 'openai', 'groq']

type Served = { readonly home: string; readonly check: KeyCheck }

type VoiceState =
  | ReturnType<typeof file_config_read>
  | { readonly kind: 'link'; readonly stamp: string }
type VoiceStart = { readonly order: number; readonly state: VoiceState }

let served: Served | null = null
let voice_order = 0
let voice_kept_order = 0
let voice_kept_state: VoiceState | null = null

export function settings_serve(home: string | null, check: KeyCheck = key_check): void {
  assert(home === null || path.isAbsolute(home), 'the folders are in a definite place')
  served = home === null ? null : { home, check }
  voice_order = 0
  voice_kept_order = 0
  voice_kept_state = null
  assert((served === null) === (home === null), 'settings are served where there is a home')
}

export function settings_home(): string | null {
  assert(served === null || path.isAbsolute(served.home), 'the folders are in a definite place')
  return served?.home ?? null
}

export function boards_about(ids: readonly string[]): ReadonlyMap<string, string> {
  const about = new Map<string, string>()
  assert(ids.length <= board_sessions_count_max, 'the boards asked of are the listed ones')

  if (served === null) return about

  for (const id of ids) {
    const folder = folder_find(served.home, id)
    const words = folder === null ? null : board_words_read(folder)

    if (words !== null && words !== '') about.set(id, about_of(words))
  }

  assert(about.size <= ids.length, 'only boards asked of are told of')
  return about
}

export type SettingsOptions = {
  readonly registry: BoardRegistry
  readonly home_file?: HomeFile
  readonly handshake_origin?: () => string | null

  readonly writer: boolean
  readonly unheard: boolean

  readonly who: string
  readonly on_fatal: (error: AssertionError) => void
}

const setting_failure = (error: unknown): Response => {
  const message = error instanceof HomeFileBroken
    ? error.message
    : 'The setting was not kept. Check storage and retry.'
  return json_error(503, 'storage_failure', message)
}

export function settings_route(request: Request, url: URL, options: SettingsOptions) {
  assert(settings_paths.includes(url.pathname), 'only the settings routes come here')
  const link = options.handshake_origin?.() ?? null
  assert(link === null || link.startsWith('https://'), 'a link from elsewhere is https')
  return settings_answer(request, url, options, link).catch((error) => {
    if (error instanceof AssertionError) options.on_fatal(error)

    return setting_failure(error)
  })
}

async function settings_answer(
  request: Request,
  url: URL,
  options: SettingsOptions,
  link: string | null,
): Promise<Response> {
  const { registry, writer, unheard } = options
  assert(settings_paths.includes(url.pathname), 'only the settings routes come here')
  assert(link === null || link.length > 0, 'a link is an address or none')
  const posted = request.method === 'POST'

  if (served === null || (!posted && request.method !== 'GET')) {
    await body_discard(request)
    return served === null
      ? json_error(503, 'settings_unserved', 'This board serves no settings.')
      : json_error(405, 'method_not_allowed', 'Use GET to read settings, and POST to change one.')
  }

  if (posted && !writer) {
    await body_discard(request)
    return json_error(403, 'unpaired', 'Only a paired device changes a setting.')
  }

  try {
    if (url.pathname === path_board_prompt) {
      const kept = await board_prompt_route(request, url, registry, served.home)

      if (posted && kept.ok) console.error(`settings: a board's prompt changed by ${options.who}`)

      return kept
    }

    if (url.pathname === path_settings) {
      if (posted) await body_discard(request)

      return posted
        ? json_error(405, 'method_not_allowed', 'Change one setting at its own address.')
        : settings_response(link, options.home_file)
    }

    if (!posted) return json_error(405, 'method_not_allowed', 'Use POST to change a setting.')

    const kept = await setting_post(
      request, url.pathname, served.check, unheard, registry.clock(), options.home_file,
    )

    const what = url.pathname.slice(path_settings.length + 1)

    if (kept.ok) console.error(`settings: ${what} changed by ${options.who}`)

    return kept
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return setting_failure(error)
  }
}

function settings_response(link: string | null, file?: HomeFile): Response {
  const read = agents_read()
  const agents = (Array.isArray(read) ? read : []).map((agent) => ({
    name: agent.name,
    model: agent.model ?? null,
    permissions: agent.permissions,
    folder: agent.folder,
  }))
  const prompt = prompt_read() ?? ''
  assert(agents.length <= agents_max, 'the agents set up are few')
  assert([...prompt].length <= prompt_chars_max, 'a prompt shown is bounded')
  assert(typeof package_json.version === 'string', 'a build has a version')
  return json_no_store({
    prompt,
    agents,
    voice: { hear: voice_hear_read(), keep: file?.setting_get('voice_keep') !== 'off' },
    link,
    version: package_json.version,
  })
}

function voice_hear_read(file = voice_config_path()): Hear | null {
  assert(path.isAbsolute(file), 'the voice file is read from a definite place')
  try {
    const named = fs.lstatSync(file, { throwIfNoEntry: false })
    if (named !== undefined && !named.isFile()) return null
  } catch {
    return null
  }
  const kept = file_config_read(file, config_bytes_max)
  if (kept.kind !== 'text') return null
  let hear: unknown
  try {
    hear = toml_parse(kept.text).hear
  } catch {
    return null
  }
  const found = hears.find((known) => known === hear) ?? null
  assert(found === null || hears.includes(found), 'a known place to hear')
  return found
}

async function setting_post(
  request: Request,
  pathname: string,
  check: KeyCheck,
  unheard: boolean,
  time: Time,
  file?: HomeFile,
) {
  assert(pathname !== path_settings && pathname !== path_board_prompt, 'one setting is posted')
  const voice = pathname === path_voice ? voice_begin() : null
  const body = await body_read(request, settings_request_size_bytes_max)

  if (!body.ok) return body.response

  const value = object_read(body.value)

  if (value === null) return json_error(400, 'invalid_body', 'Send a JSON object.')

  if (pathname === path_prompt) return prompt_keep(value)

  if (pathname === path_agent) return agent_keep(value)

  if (pathname === path_voice_keep) return recordings_keep(value, file)

  assert(pathname === path_voice, 'every setting posted is handled')
  assert(voice !== null, 'a voice setting has its order and file state')
  return voice_keep(value, request, check, unheard, time, voice)
}

function text_refusal(text: unknown, chars_max: number): Response | null {
  assert(chars_max > 0 && chars_max <= settings_request_size_bytes_max, 'text is bounded')

  if (typeof text !== 'string') return json_error(400, 'invalid_text', 'Send text, the words.')

  if (text.length > chars_max) {
    return json_error(413, 'text_too_long', `Send at most ${chars_max} characters.`)
  }

  if (unplain_pattern.test(text) || text.includes('\ufffd')) {
    return json_error(400, 'text_not_plain', 'Send plain text: no control characters.')
  }

  assert(text.length <= chars_max, 'kept text is within its limit')
  return null
}

function prompt_keep(value: Record<string, unknown>): Response {
  const refusal = text_refusal(value.text, prompt_chars_max)

  if (refusal !== null) return refusal

  const text = value.text as string
  const file = prompt_config_path()
  assert(path.isAbsolute(file), 'the prompt is kept in a definite place')

  const kept = text.trim() === ''
    ? config_folder_use(file, (base) => {
        fs.rmSync(path.join(base, path.basename(file)), { force: true })
        return true
      }) === true
    : config_file_write(file, text)

  if (!kept || (prompt_read(file) ?? '') !== text.trim()) {
    return setting_failure(new Error('the prompt was not kept'))
  }

  return json_no_store({ status: 'success', code: 'prompt_kept' })
}

function agent_keep(value: Record<string, unknown>): Response {
  const { name, permissions } = value
  const mode = permissions_modes.find((known) => known === permissions)

  if (typeof name !== 'string' || mode === undefined) {
    const modes = permissions_modes.join(', ')
    return json_error(400, 'invalid_agent', `Send name, and permissions: one of ${modes}.`)
  }

  const agents = agents_read()

  if (!Array.isArray(agents)) return json_error(409, 'agents_unread', agents_sentence(agents))

  if (!agents.some((agent) => agent.name === name)) {
    return json_error(404, 'unknown_agent', 'No agent has that name. Read the settings.')
  }

  if (!agents_permissions_save(name, mode)) {
    const message = `Change permissions in ${agents_config_path()}: it is not laid out as expected.`
    return json_error(409, 'agent_not_kept', message)
  }

  const kept = agents_read()

  if (!Array.isArray(kept) || kept.find((agent) => agent.name === name)?.permissions !== mode) {
    return setting_failure(new Error('the agent setting was not kept'))
  }

  return json_no_store({ status: 'success', code: 'agent_kept' })
}

function recordings_keep(value: Record<string, unknown>, file?: HomeFile): Response {
  const { keep } = value

  if (typeof keep !== 'boolean') return json_error(400, 'invalid_keep', 'Send keep: true or false.')

  if (file === undefined) return json_error(503, 'settings_unserved', 'Nothing keeps this setting.')

  assert(served !== null, 'a setting is changed where settings are served')

  if (keep) file.setting_delete('voice_keep')
  else file.setting_set('voice_keep', 'off')

  assert((file.setting_get('voice_keep') !== 'off') === keep, 'the choice reads back')
  return json_no_store({ status: 'success', code: 'recordings_kept' })
}

const agents_sentence = (problem: { error: string }) =>
  problem.error.endsWith('.') ? problem.error : `${problem.error}.`

function voice_state_read(file: string): VoiceState {
  assert(path.isAbsolute(file), 'the voice file is read from a definite place')
  assert(path.basename(file) === 'voice.toml', 'the voice file has its own name')
  const link = file_config_link(file, config_bytes_max)
  if (link.kind === 'link') return link
  if (link.kind === 'refused') return { kind: 'refused' }
  return file_config_read(file, config_bytes_max)
}

function voice_begin(): VoiceStart {
  assert(voice_order < Number.MAX_SAFE_INTEGER, 'voice choices stay ordered')
  voice_order += 1
  const file = voice_config_path()
  assert(path.isAbsolute(file), 'the voice file is read from a definite place')
  return { order: voice_order, state: voice_state_read(file) }
}

function voice_state_same(left: VoiceState, right: VoiceState): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'missing' || left.kind === 'refused') return true
  if (left.kind === 'link') return right.kind === 'link' && left.stamp === right.stamp
  if (left.kind !== 'text' || right.kind !== 'text') return false
  return left.text === right.text && left.mode === right.mode && left.stamp === right.stamp
}

function voice_state_desired(state: VoiceState, voice: Voice): boolean {
  if (state.kind !== 'text' || state.mode !== 0o600) return false
  try {
    const parsed = toml_parse(state.text)
    if (parsed.hear !== voice.hear) return false
    return voice.hear === 'here' ? parsed.key === undefined : parsed.key === voice.key
  } catch {
    return false
  }
}

async function voice_keep(
  value: Record<string, unknown>,
  request: Request,
  check: KeyCheck,
  unheard: boolean,
  time: Time,
  start: VoiceStart,
): Promise<Response> {
  const hear = hears.find((known) => known === value.hear)

  if (hear === undefined) return json_error(400, 'invalid_hear', 'Send hear: here, openai or groq.')

  if (hear === 'here') return voice_kept({ hear }, true, start)

  if (!unheard) {
    const message = 'Send a key over https only: open the board by its https address.'
    return json_error(400, 'key_in_clear', message)
  }

  const key = value.key

  if (typeof key !== 'string' || !key_plain(key)) {
    const message = 'That is not a key: one line of letters, digits, - and _.'
    return json_error(400, 'invalid_key', message)
  }

  const { signal, cancel } = body_timeout(request, check_ms, time)
  const taken = await body_wait(request, check(hear, key, signal)).finally(() => cancel?.())
  const denied = body_revoked(request)

  if (denied !== null) return denied

  if (taken === false) return json_error(403, 'key_refused', 'The service refused that key.')

  assert(taken === true || taken === null, 'the service took the key, or did not answer')
  return voice_kept({ hear, key }, taken === true, start)
}

function voice_kept(voice: Voice, checked: boolean, start: VoiceStart): Response {
  const file = voice_config_path()
  assert(path.isAbsolute(file), 'the voice file is kept in a definite place')
  const written = config_folder_use(file, (base) => {
    const name = path.basename(file)
    const now = voice_state_read(file)
    const desired = (now.kind === 'text' ? voice_with_options(now.text, voice) : null) ??
      voice_text(voice, false)
    if (voice_state_desired(now, voice)) {
      if (start.order > voice_kept_order) {
        voice_kept_order = start.order
        voice_kept_state = now
      }
      return 'kept' as const
    }
    const temporary = path.join(base, `${name}.${randomBytes(8).toString('hex')}.tmp`)
    try {
      fs.writeFileSync(temporary, desired, { mode: 0o600, flag: 'wx' })
      file_forced(temporary)
      const same = voice_state_same(start.state, now)
      const own = voice_kept_state !== null && voice_state_same(voice_kept_state, now)
      const earlier_own = own && voice_kept_order < start.order
      if (voice_kept_order > start.order || (!same && !earlier_own)) {
        return 'changed' as const
      }
      fs.renameSync(temporary, path.join(base, name))
      voice_kept_order = start.order
      voice_kept_state = file_config_read(file, config_bytes_max)
      return 'kept' as const
    } finally {
      temporary_remove(temporary)
    }
  })

  if (written === 'changed') {
    const message = 'The hearing choice changed while the key was checked. Choose again.'
    return json_error(409, 'voice_changed', message)
  }

  if (written !== 'kept' || voice_hear_read(file) !== voice.hear) {
    return setting_failure(new Error('the voice file was not kept'))
  }

  return json_no_store({ status: 'success', code: 'voice_kept', checked })
}

async function board_prompt_route(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  home: string,
): Promise<Response> {
  assert(path.isAbsolute(home), 'the folders are in a definite place')
  const posted = request.method === 'POST'
  const body = posted ? await body_read(request, settings_request_size_bytes_max) : null

  if (body !== null && !body.ok) return body.response

  const id = url.searchParams.get('session')

  if (id === null || !board_id_pattern.test(id)) {
    return json_error(400, 'malformed_session', 'Name the board with a session id.')
  }

  const session = registry.find(id)

  if (session === null) return lookup_error({ kind: 'not_found' })

  if (body === null) {
    const folder = folder_find(home, id)
    const stands = folder === null ? '' : board_words_read(folder)

    if (stands === null) return words_unplain()

    if (stands.length > agents_chars_max) {
      const message = 'These words are too long to show here. Edit AGENTS.md on the computer.'
      return json_error(409, 'board_prompt_long', message)
    }

    return json_no_store({ text: stands })
  }

  const { text, base } = object_read(body.value) ?? {}
  const refusal = text_refusal(text, agents_chars_max)

  if (refusal !== null) return refusal

  if (base !== undefined && typeof base !== 'string') {
    return json_error(400, 'invalid_base', 'Send base as the words you read, or leave it out.')
  }

  return board_prompt_keep(home, id, session.name, text as string, base)
}

const words_bytes_max = 4 * agents_chars_max

function board_words_read(folder: string): string | null {
  assert(path.isAbsolute(folder), 'the board folder is in a definite place')
  assert(path.basename(path.dirname(folder)) === 'boards', 'a board folder is under boards')
  try {
    const chain = [path.dirname(folder), path.basename(folder)]
    return folder_use_outer(chain, (held) => {
      temps_swept(held, (base) => base === 'AGENTS.md', folder)
      return words_whole(path.join(held, 'AGENTS.md'))
    })
  } catch (error) {
    if (error instanceof AssertionError) throw error
    return null
  }
}

function words_whole(file: string): string | null {
  assert(path.isAbsolute(file), 'the words are read from a definite place')
  assert(path.basename(file) === 'AGENTS.md', "the words are the board's own")
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let fd: number

  try {
    fd = fs.openSync(file, flags)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? '' : null
  }

  try {
    const stat = fs.fstatSync(fd)

    if (!stat.isFile() || stat.nlink !== 1) return null

    const bytes = Buffer.alloc(Math.min(stat.size, words_bytes_max))
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0)
    const text = bytes.subarray(0, count).toString('utf8').trim()
    if (unplain_pattern.test(text)) return null
    return stat.size > words_bytes_max ? text.padEnd(agents_chars_max + 1) : text
  } finally {
    fs.closeSync(fd)
  }
}

function words_write(file: string, text: string): void {
  assert(path.basename(file) === 'AGENTS.md', "the words are the board's own")
  assert(text.length <= agents_chars_max, 'the words kept are within their limit')
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
    file_forced(temporary)
    fs.renameSync(temporary, file)
    try {
      folder_forced(path.dirname(file))
    } catch {}
  } finally {
    temporary_remove(temporary)
  }
}

function board_words_write(folder: string, text: string): boolean {
  assert(path.isAbsolute(folder), 'the board folder is in a definite place')
  assert(path.basename(path.dirname(folder)) === 'boards', 'a board folder is under boards')
  try {
    const chain = [path.dirname(folder), path.basename(folder)]
    folder_use_outer(chain, (held) => words_write(path.join(held, 'AGENTS.md'), text))
    return true
  } catch (error) {
    if (error instanceof AssertionError) throw error
    return false
  }
}

const words_unplain = () =>
  json_error(409, 'board_prompt_unplain', "This board's AGENTS.md is not a plain file.")

function board_prompt_keep(
  home: string,
  id: string,
  name: string | null,
  text: string,
  base: unknown,
): Response {
  assert(board_id_pattern.test(id), 'a board is named by its id')
  assert(text.length <= agents_chars_max, 'the words kept are within their limit')
  const found = folder_find(home, id)
  const stands = found === null ? '' : board_words_read(found)

  if (stands === null) return words_unplain()

  if (stands.length > agents_chars_max) {
    const message = 'These words are too long to change here. Edit AGENTS.md on the computer.'
    return json_error(409, 'board_prompt_long', message)
  }

  if (typeof base === 'string' && base.trim() !== stands) {
    const message = 'An agent changed these words meanwhile. Open them again.'
    return json_error(409, 'board_prompt_changed', message)
  }

  const folder = folder_bare(home, id, name)

  if (folder === null || !board_words_write(folder, text)) {
    return json_error(503, 'storage_failure', 'The words were not kept.')
  }

  return json_no_store({ status: 'success', code: 'board_prompt_kept' })
}

function object_read(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  assert(typeof value === 'object', 'a read body is an object')
  assert(!Array.isArray(value), 'a read body is not a list')
  return value as Record<string, unknown>
}
