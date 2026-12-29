// The commands. Each one returns a single outcome; printing it is the caller's job.

import fs from 'node:fs'
import { isIPv4 } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { board_default_id, board_id_pattern, board_query } from '../shared/board_session'
import {
  fetch_attempts_count_max,
  path_status,
  poll_interval_ms,
  port_default,
  stage_open_wait_ms_max,
  start_wait_ms_max,
  stop_wait_ms_max,
} from '../shared/constants'
import type { BoardStatus, DaemonStatus } from '../server/http'
import { process_alive } from '../server/server_state'
import {
  api_request, board_find, image_fetch, pairing_get, take_request_never_sent, type Found,
} from './board_client'
import {
  browser_open, build, build_stale, data_directory, installed, log_file, log_tail, port_any,
  port_free, port_from_env, repo_root, server_spawn, sources_uncommitted, sources_warning,
  static_directory,
} from './board_process'
import { exit_codes, failure, success, type Outcome } from './output'
import { folder_make } from './context_files'

import type { BoardFlags } from './whiteboard_commands'
import { sleep } from '../runtime/runtime'

export type Options = BoardFlags & {
  readonly port: number | null
  readonly no_open: boolean
  readonly out: string | null
  readonly file: string | null
  // The board session a command is about: null to resolve home once. A name for a board.
  readonly session: string | null
  readonly name: string | null
  // The project a new board is filed in, or a board is moved to; --loose moves it to none.
  readonly project?: string
  readonly loose?: boolean

  // The project a new project is made in, or a project is moved into; --top moves it to the top.
  readonly in?: string
  readonly top?: boolean
  // Whether a person is reading: only then is the QR code worth printing.
  readonly terminal: boolean
}

// A running board, and the status of the one board session a command is about.
export type SessionFound = { port: number; status: BoardStatus }

const command_start = 'yink start'
const command_fetch = 'yink fetch'
const command_stop = 'yink stop'
export const command_session_list = 'yink session-list --json'
export const output_directory_root = path.join(os.tmpdir(), 'tldraw-sync')

// A suggested retry must target the same identity even if home changes.
export function session_flag(session: string): string {
  assert(board_id_pattern.test(session), 'a board id is well formed')
  return ` --session ${session}`
}

// Where a command writes for a board when it is not told: the default board keeps the paths it
// always had, and every other board has a folder of its own, so two boards never overwrite each
// other's image or snapshot.
export function output_directory(session: string, root = output_directory_root): string {
  assert(board_id_pattern.test(session), 'a board id is well formed')
  const directory = session === board_default_id
    ? root
    : path.join(root, 'sessions', session)
  assert(path.isAbsolute(directory), 'an output directory is absolute')
  return directory
}

// The output folders to make and hold open for a board: real tmpdir root, then each folder we
// own beneath it so no link in the path is followed.
export function output_folders(session: string, root = output_directory_root): string[] {
  assert(board_id_pattern.test(session), 'a board id is well formed')
  const below =
    session === board_default_id
      ? [path.basename(root)]
      : [path.basename(root), 'sessions', session]
  return [fs.realpathSync(path.dirname(root)), ...below]
}

// The output folders to make and hold open for a board's native files: real tmpdir root, then
// each folder we own beneath it so no link in the path is followed.
export function output_native_folders(session: string, root = output_directory_root): string[] {
  return [...output_folders(session, root), 'native']
}

// Finds the running board and the status of the named session, or the outcome that says why
// there is none. Capture the home id at discovery; all subsequent requests name that board.
export async function session_find(session: string | null): Promise<SessionFound | Outcome> {
  const found = await board_find(data_directory())
  if (found.kind !== 'running') return not_running(found)

  const port = found.status.port
  session ??= found.status.session
  if (session === null) {
    return failure('no_boards', 'There are no boards yet.',
      { action: 'run', command: 'yink session-create --json' })
  }

  const answer = await api_request(port, `${path_status}?${board_query(session)}`, null)
  if (answer.kind === 'unreachable') return not_running({ kind: 'not_running' })
  if (answer.status === 404) return session_unknown(session)
  if (answer.status !== 200) {
    return failure('board_unavailable', `The board ${session} cannot be opened right now.`,
      { action: 'retry', command: `yink status --session ${session} --json` },
      exit_codes.not_ready)
  }

  if (!status_valid(answer.body, session)) return invalid_response()

  const status = answer.body
  assert(status.session === session, 'the status is of the board asked for')
  return { port, status }
}

export const invalid_response = (): Outcome =>
  failure('invalid_response', 'Unexpected response from the board.', {
    action: 'ask_human',
    message: 'Restart the board and try again.',
  })

function http_url(value: unknown, plain: boolean): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && (!plain || (url.search === '' && url.hash === ''))
  } catch {
    return false
  }
}

function status_valid(value: unknown, session: string): value is BoardStatus {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const s = value as Record<string, unknown>
  return (
    s.app === 'tldraw-sync' &&
    s.session === session &&
    typeof s.pid === 'number' &&
    typeof s.port === 'number' &&
    (s.session_name === null || typeof s.session_name === 'string') &&
    typeof s.pen_connected === 'boolean' &&
    typeof s.stage_connected === 'boolean' &&
    typeof s.shapes_count === 'number' &&
    typeof s.agent_revision === 'number' &&
    http_url(s.draw_url, true) &&
    http_url(s.stage_url, false)
  )
}

export function session_unknown(session: string): Outcome {
  assert(session.length > 0, 'an unknown session is named')
  return failure('unknown_session', `No board has the session id ${session}.`,
    { action: 'run', command: command_session_list })
}

export function daemon_upgrade(): Outcome {
  return failure('upgrade_required', 'The running daemon cannot guarantee native boards.', {
    action: 'ask_human', message: 'Stop the old daemon and start the matching CLI and server.',
  })
}

export async function start(options: Options): Promise<Outcome> {
  const directory = data_directory()
  let found = await board_find(directory)
  // Another start may be bringing the board up right now: give it the time a start gets.
  if (found.kind === 'not_responding') found = await running_wait(directory, { phase: 'waiting' })
  if (found.kind === 'not_responding') return not_running(found)
  if (found.kind === 'running') {
    if (found.status.native_only !== true) return daemon_upgrade()
    if (options.port !== null && options.port !== found.status.port) {
      return failure('running_on_other_port',
        `The board is already running on port ${found.status.port}.`,
        { action: 'run', command: `${command_stop} && ${command_start} --port ${options.port}` })
    }
    return board_ready(found.status, 'already_running', options)
  }

  const prepared = prepare()
  if (prepared !== null) return prepared
  const port = await port_pick(options.port ?? port_from_env())
  if (typeof port !== 'number') return port

  const spawned = server_spawn(port, directory)
  if (!spawned.ok) {
    return failure('start_failed',
      'The board did not start: this computer refused to start its process.',
      {
        action: 'ask_human',
        message: 'Free some processes or raise the process limit, then try again.',
      })
  }
  const started = await running_wait(directory, { phase: 'starting', spawned })
  if (started.kind !== 'running') {
    const last_line = log_tail(directory).split('\n').at(-1) ?? ''
    return failure('start_failed',
      `The board did not start${last_line === '' ? '' : ` ("${last_line}")`}. `
        + `Its log is ${log_file(directory)}.`,
      { action: 'ask_human', message: `Read ${log_file(directory)} to see why.` })
  }
  assert(started.status.pid === spawned.pid, 'the board that answers is the one started')
  return board_ready(started.status, 'started', options)
}

// Waits for the board to answer: any board, or the one just spawned.
async function running_wait(
  directory: string,
  startup:
    | { phase: 'waiting' }
    | { phase: 'starting'; spawned: { pid: number; exited: () => boolean } },
): Promise<Found> {
  let found: Found = { kind: 'not_running' }
  for (let waited_ms = 0; waited_ms < start_wait_ms_max; waited_ms += poll_interval_ms) {
    found = await board_find(directory)
    if (startup.phase === 'waiting') {
      if (found.kind !== 'not_responding') return found
    } else {
      if (found.kind === 'running' && found.status.pid === startup.spawned.pid) return found
      if (startup.spawned.exited()) return { kind: 'not_running' }
    }
    await sleep(poll_interval_ms)
  }
  return found
}

async function board_ready(status: DaemonStatus, code: string, options: Options): Promise<Outcome> {
  assert(code === 'started' || code === 'already_running', 'a board is ready one of two ways')
  const stage_opened = !status.stage_connected && !options.no_open && browser_open(status.stage_url)
  const pairing = options.terminal ? await pairing_get(status.port) : null
  const code_text = pairing && (await import('../server/pairing')).pairing_terminal(pairing)
  const lines = [
    code === 'started' ? 'The board is running.' : 'The board was already running.',
    '',
    ...(pairing === null ? []
      : ['Scan with your phone or tablet camera to draw:', '', code_text, '']),
    `  Draw      ${status.draw_url}`,
    `  Local     ${status.stage_url}${stage_opened ? '  (opened in your browser)' : ''}`,
    `  Fetch     ${command_fetch}`,
    '',
    `It runs in the background. Stop it with: ${command_stop}`,
  ]
  return success(code, lines.join('\n'), status.draw_url, {
    pid: status.pid,
    port: status.port,
    protocol: status.protocol,
    generation: status.generation,
    draw_url: status.draw_url,
    stage_url: status.stage_url,
    stage_opened,
    log_file: log_file(data_directory()),
  })
}

// Dependencies installed and the client built from the current sources.
export function prepare(): Outcome | null {
  if (!installed()) {
    return failure('not_installed', 'Dependencies are not installed.',
      { action: 'run', command: `cd ${repo_root} && bun install` })
  }
  if (build_stale() && !build().ok) {
    return failure('build_failed', 'The client did not build.',
      { action: 'ask_human', message: `Run \`bun run build\` in ${repo_root} to see why.` })
  }
  return null
}

export async function port_pick(requested: number | null): Promise<number | Outcome> {
  if (requested !== null) {
    if (await port_free(requested)) return requested
    return failure('port_busy', `Port ${requested} is taken by another program.`,
      { action: 'run', command: command_start })
  }
  if (await port_free(port_default)) return port_default
  return await port_any()
}

export function not_running(found: Found): Outcome {
  assert(found.kind !== 'running', 'only a board that is not running is reported so')
  if (found.kind === 'not_responding') {
    const { pid, port } = found.state
    return failure('not_responding',
      `A board process (pid ${pid}) holds port ${port} but does not answer.`,
      { action: 'ask_human', message: `Stop process ${pid}, then run ${command_start}.` })
  }
  return failure('not_running', 'The board is not running.',
    { action: 'run', command: command_start }, exit_codes.not_running)
}

export function unconfirmed(check: string): Outcome {
  if (take_request_never_sent()) return not_running({ kind: 'not_running' })
  return failure(
    'save_unconfirmed',
    'The board did not confirm the change, which may already be saved.',
    { action: 'ask_human', message: `Check with ${check} before trying again.` },
  )
}

// The selected board's draw page on this Mac's Tailscale address: same port and path, no query
// or fragment, so it can never carry a credential. Null when Tailscale is not active.
export function draw_url_tailnet(draw_url: string, address: string | null): string | null {
  if (address === null) return null

  assert(isIPv4(address), "a tailnet address is this machine's IPv4")
  const url = new URL(draw_url)
  assert(url.protocol === 'http:', 'a draw page is plain HTTP')
  assert(url.search === '' && url.hash === '', 'a draw page address carries no credential')
  url.hostname = address
  assert(url.pathname === new URL(draw_url).pathname, 'the same board is drawn on')
  return url.href
}

// Discovery runs beside the board lookup and is bounded by its own status probe timeout. Only
// the command line asks; the browser's status polling never waits for it.
export async function status(
  options: Options,
  tailnet_address: () => Promise<string | null>,
): Promise<Outcome> {
  const [found, address] = await Promise.all([session_find(options.session), tailnet_address()])
  if ('kind' in found) return found
  const board = found.status
  const tailnet_draw_url = draw_url_tailnet(board.draw_url, address)
  const name = board.session_name === null ? 'untitled' : `“${board.session_name}”`
  const human = [
    `The board is running on port ${board.port} (pid ${board.pid}).`,
    `  Board     ${board.session} (${name})`,
    `  Draw      ${board.draw_url}  ${board.pen_connected ? 'device connected' : 'no device'}`,
    ...(tailnet_draw_url === null ? [] : [`  Tailnet   ${tailnet_draw_url}`]),
    `  Local     ${board.stage_url}  ${board.stage_connected ? 'open' : 'not open'}`,
    `  Drawing   ${board.shapes_count} ${board.shapes_count === 1 ? 'shape' : 'shapes'}`,
    `  Agent edits    Revision ${board.agent_revision}`,
  ].join('\n')
  const { app: _, ...data } = board
  return success('running', human, board.draw_url, { ...data, tailnet_draw_url })
}

export async function stop(): Promise<Outcome> {
  const found = await board_find(data_directory())
  if (found.kind === 'not_running') {
    return success('already_stopped', 'The board was not running.', '', {})
  }
  if (found.kind === 'not_responding') return not_running(found)

  const { pid } = found.status
  process.kill(pid, 'SIGTERM')
  // A quiet board usually exits in the first few milliseconds. Check its
  // process locally before waiting a full poll. A slow save keeps its budget.
  const first_ms = 10
  for (let waited_ms = 0; waited_ms < stop_wait_ms_max;) {
    if (!process_alive(pid)) return success('stopped', 'The board is saved and stopped.', '', {})
    const pause_ms = waited_ms < poll_interval_ms ? first_ms : poll_interval_ms
    await sleep(pause_ms)
    waited_ms += pause_ms
  }
  return failure('stop_timeout', `The board (pid ${pid}) did not stop in time.`,
    { action: 'ask_human', message: `Stop process ${pid}.` })
}

export async function fetch_drawing(
  options: Options,
  output_root = output_directory_root,
): Promise<Outcome> {
  const image = await image_current(options)
  if ('kind' in image) return image
  assert(image.bytes.byteLength > 0, 'a fetch ends in an image or an outcome')
  return image_save(image.bytes, image.document_hash, image.session, options.out, output_root)
}

export type ImageCurrent = {
  bytes: Uint8Array
  document_hash: string
  port: number
  session: string
}

// The image of the drawing as it is now, opening the Mac page to render it if needed.
export async function image_current(options: Options): Promise<ImageCurrent | Outcome> {
  const found = await session_find(options.session)
  if ('kind' in found) return found
  const { port } = found
  const session = found.status.session
  const retry = `${command_fetch}${session_flag(session)} --json`
  let stage_opened = false

  for (let attempt = 0; attempt < fetch_attempts_count_max; attempt += 1) {
    const image = await image_fetch(port, session)
    if (image.kind === 'image') {
      return { bytes: image.bytes, document_hash: image.document_hash, port, session }
    }
    if (image.kind === 'unreachable') return not_running({ kind: 'not_running' })
    if (image.kind === 'unknown_session') return session_unknown(session)
    if (image.kind === 'empty') {
      return failure('board_empty', 'The board is empty.',
        { action: 'ask_human', message: 'Draw something on a tablet or phone, then ask again.' },
        exit_codes.board_empty)
    }
    // The image is behind the drawing. Without the board's Mac page, nothing will render it.
    const board = await session_find(session)
    if ('kind' in board) return board
    if (!board.status.stage_connected) {
      const opened = await stage_open(board.status, options.no_open, stage_opened)
      if (opened !== null) return opened
      stage_opened = true
    }
  }
  return failure('image_not_ready', 'The local board did not render the drawing in time.',
    { action: 'retry', command: retry }, exit_codes.not_ready)
}

// Opens the Mac page and waits for it to connect. Returns a failure, or null once connected.
// The page is opened for a picture, not for the person, and its address says so: it closes
// itself when no more pictures are asked of it.
export async function stage_open(
  board: BoardStatus,
  no_open: boolean,
  opened_before: boolean,
): Promise<Outcome | null> {
  const ask = `Open ${board.stage_url} in a browser on the computer, then ask again.`
  if (no_open) {
    return failure('stage_closed',
      'The drawing changed, and the local tab that renders it is closed.',
      { action: 'ask_human', message: ask }, exit_codes.not_ready)
  }
  const { stage_lent_url } = await import('../shared/board_render')
  if (!opened_before && !browser_open(stage_lent_url(board.stage_url))) {
    return failure('stage_closed', 'The local tab that renders the drawing could not be opened.',
      { action: 'ask_human', message: ask }, exit_codes.not_ready)
  }
  for (let waited_ms = 0; waited_ms < stage_open_wait_ms_max; waited_ms += poll_interval_ms) {
    const found = await session_find(board.session)
    if ('kind' in found) return found
    if (found.status.stage_connected) return null
    await sleep(poll_interval_ms)
  }
  return failure('image_not_ready', 'The local board was opened but did not connect in time.',
    { action: 'ask_human', message: ask }, exit_codes.not_ready)
}

function image_write(file: string, bytes: Uint8Array): void {
  assert(bytes.byteLength > 0, 'an image is never empty')
  // Written aside and renamed, so a reader never sees half an image.
  const partial = `${file}.${process.pid}.partial`
  // Made anew, so that a link put under its name is not written through.
  fs.rmSync(partial, { force: true })
  fs.writeFileSync(partial, bytes, { mode: 0o600, flag: 'wx' })
  fs.renameSync(partial, file)
  assert(fs.lstatSync(file).size === bytes.byteLength, 'the saved image is complete')
}

function image_save(
  bytes: Uint8Array,
  document_hash: string,
  session: string,
  out: string | null,
  output_root: string,
): Outcome {
  assert(bytes.byteLength > 0, 'an image is never empty')
  assert(out === null || out.length > 0, 'an image is saved somewhere')
  const file = path.resolve(out ?? path.join(output_directory(session, output_root), 'drawing.png'))
  if (out === null) {
    try {
      folder_make(output_folders(session, output_root), (held) => {
        image_write(path.join(held, 'drawing.png'), bytes)
      })
    } catch {
      return failure('image_not_saved', 'The drawing could not be saved.', {
        action: 'fix_usage',
        command: `${command_fetch}${session_flag(session)} --out <file>`,
      })
    }
  } else {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      image_write(file, bytes)
    } catch {
      return failure('image_not_saved', 'The drawing could not be saved.', {
        action: 'fix_usage',
        command: `${command_fetch}${session_flag(session)} --out <file>`,
      })
    }
  }
  return success('image_saved', `Saved the drawing to ${file}`, file, {
    path: file,
    session,
    document_hash,
    bytes_count: bytes.byteLength,
  })
}

// Runs the board in this process. The process stays alive for as long as the server listens.
export async function serve(options: Options): Promise<Outcome> {
  const directory = data_directory()
  const found = await board_find(directory)
  if (found.kind === 'not_responding') return not_running(found)
  if (found.kind === 'running') {
    return failure('already_running', 'A board is already running for this data directory.',
      { action: 'run', command: command_stop })
  }
  const prepared = prepare()
  if (prepared !== null) return prepared
  const warning = sources_warning(sources_uncommitted(), repo_root)
  if (warning !== null) console.error(warning)
  const port = await port_pick(options.port ?? port_from_env())
  if (typeof port !== 'number') return port

  // Only serve owns a board. A poll or an acknowledgement can run hundreds of
  // times per gate and needs none of the server's sync, storage or HTTP setup.
  const { server_run } = await import('../server/server_run')
  const { pairing_terminal } = await import('../server/pairing')
  const result = await server_run({ port, data_directory: directory, static_directory })
  if (result.kind === 'held') {
    const held = await board_find(directory)
    if (held.kind === 'not_responding') return not_running(held)
    return failure('already_running', `A board (pid ${result.state.pid}) is already running.`,
      { action: 'run', command: command_stop })
  }
  if (result.kind === 'port_busy') {
    return failure('port_busy', `Port ${port} is taken by another program.`,
      { action: 'run', command: command_start })
  }
  if (result.kind === 'not_built') {
    return failure('build_failed', 'The client has not been built.',
      { action: 'ask_human', message: `Run \`bun run build\` in ${repo_root}.` })
  }
  if (result.kind === 'storage_damaged') {
    return failure('storage_damaged', `${result.message} Nothing was overwritten.`,
      { action: 'ask_human', message: `Move ${directory} aside to start an empty board.` })
  }

  assert(result.kind === 'serving', 'every other result was handled')
  const stage_url = `http://localhost:${result.port}`
  const lines = [
    ...(options.terminal ? ['Scan with your phone or tablet camera to draw:', '',
      pairing_terminal(result.pairing), ''] : []),
    `  Draw      ${result.pairing.url}`,
    `  Local     ${stage_url}`,
    `  Fetch     ${command_fetch}`,
    '',
    'Serving until Ctrl-C.',
  ]
  return success('serving', lines.join('\n'), result.pairing.url, {
    pid: process.pid,
    port: result.port,
    draw_url: result.pairing.url,
    stage_url,
  })
}
