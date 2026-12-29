// The board's process: claim the data directory, open the saved board, and serve it. The
// command line runs this, in the foreground for `serve` and in a background process for
// `start`. Each way it can fail to start is returned, so the caller can report it plainly.

import { license_read } from './canvas_license'
import fs from 'node:fs'
import path from 'node:path'
import { binding_directory, binding_install, bindings_prune } from '../cli/whiteboard_file'
import { feature_is_on } from '../cli/features_kept'
import { context_home, folder_remove } from '../cli/board_context'
import { home_root, native_program } from '../cli/board_process'
import { BindingArchiveFull, type PrepareBinding } from './http_attach'
import { assert, AssertionError } from '../shared/assert'
import { time_real } from '../shared/time'
import { StorageError } from './board'
import { HttpWork } from './http_work'
import { BoardWake } from './board_wake'
import { BoardRegistry, board_idle_close_ms } from './board_registry'
import { server_start, static_files_load, type ServerOptions } from './http'
import { pairing_create, pairing_host, type Pairing } from './pairing'
import { Devices } from './devices'
import { agent_wake, agents_serve } from './http_agents'
import { AgentsAsleep } from './agents_asleep'
import { settings_serve } from './http_settings'
import { models_ask, settings_stamp } from './agent_models'
import { agents_model_save } from './agents_config'
import { server_state_claim, server_state_release, type ServerState } from './server_state'
import { secure_discovery, tailnet_discovery } from './tailnet'
import { names_client } from './own_name'
import { app_files, app_id } from '../shared/app_pack'
import { handshake_keep, type HandshakeKeep } from './handshake_keep'
import { rtc_compatible, rust_rtc } from './rtc'
import { direct_log_keep } from './direct_log'
import { tally_keep } from './direct_tally'
import { TelemetryStore } from './telemetry_store'
import { SqliteFeedStore } from './sqlite_feed'
import { VoiceKeep, voice_keep_current, voice_keep_install } from './voice_keep'
import { port_map_deps } from './port_ask'
import { PortMap } from './port_map'
import { direct_peers, direct_peers_forget } from './http_direct'
import { machine_key, takeover_key } from './whiteboard_keys'
import { disk_open, session_storage } from './storage'
import { HomeFile } from './home_file'
import type { Kept } from './agents_kept'

export type ServerRunOptions = {
  readonly port: number
  readonly data_directory: string
  readonly static_directory: string
}

export type ServerRunResult =
  | { kind: 'serving'; pairing: Pairing; port: number }
  | { kind: 'held'; state: ServerState }
  | { kind: 'not_built' }
  | { kind: 'port_busy' }
  | { kind: 'storage_damaged'; message: string }

export async function server_run(options: ServerRunOptions): Promise<ServerRunResult> {
  assert(Number.isInteger(options.port), 'port is an integer')
  assert(options.port > 0 && options.port < 65536, 'port fits sixteen bits')
  assert(path.isAbsolute(options.data_directory), 'data directory is an absolute path')
  assert(path.isAbsolute(options.static_directory), 'static directory is an absolute path')
  if (!fs.existsSync(path.join(options.static_directory, 'index.html'))) {
    return { kind: 'not_built' }
  }

  const claim = server_state_claim(options.data_directory, {
    pid: process.pid,
    port: options.port,
  })
  if (claim.kind === 'held') return claim

  let static_files: ReturnType<typeof static_files_load>
  try {
    static_files = static_files_load(options.static_directory)
  } catch {
    server_state_release(options.data_directory)
    return { kind: 'not_built' }
  }
  const result = await board_serve({ ...options, static_files })
  if (result.kind !== 'serving') server_state_release(options.data_directory)
  return result
}

// What working agents said of themselves, in the data directory beside the boards.
const agents_kept = (file: HomeFile): Kept => ({
  read: () => file.setting_get('agents_state'),
  write: (text) => file.setting_set('agents_state', text),
})

// The boards, the machine's key and the paired devices, from the data directory; or why not.
type Opened =
  | {
      registry: BoardRegistry
      key: string
      devices: Devices
      wake: BoardWake
      file: HomeFile
      feeds: SqliteFeedStore
    }
  | { damaged: string }

function storage_open(options: ServerRunOptions, on_fatal: (error: Error) => void): Opened {
  assert(path.isAbsolute(options.data_directory), 'storage is opened by its full path')

  let file: HomeFile | undefined
  try {
    const disk = disk_open(options.data_directory)
    const storage = session_storage(options.data_directory)
    const home = context_home(options.data_directory, path.join(home_root, 'data'))
    const registry = BoardRegistry.open({
      time: time_real,
      disk,
      ...storage,
      disk_remove: (id) => {
        storage.disk_remove(id)
        folder_gone(home, id)
      },
      id_create: board_id_random,
    })
    const key = machine_key(disk)
    file = HomeFile.open(options.data_directory, { home, now_ms: registry.clock().now_ms() })
    const devices = Devices.open(file, registry.clock())
    // Each agent's program is asked which models it offers; the one chosen is kept in agents.toml.
    const models = {
      ask: models_ask,
      save: agents_model_save,
      settings: settings_stamp,
      thinking: () => true,
      kept: agents_kept(file),
    }
    agents_serve(devices, undefined, undefined, models)
    settings_serve(home)
    assert(registry.generation === null || registry.generation.length > 0, 'a generation or none')
    assert(/^[0-9a-f]{64}$/.test(key), 'the machine key is 32 bytes of hex')
    const wake = new BoardWake({ registry, disk, key, time: time_real, on_fatal })
    disk.write_atomic('takeover.key', Buffer.from(takeover_key(key, registry.generation)))
    wake.recover()
    workflows_open(registry, home)
    starts_open(registry, home)
    let feeds: SqliteFeedStore
    try {
      feeds = new SqliteFeedStore(path.join(options.data_directory, 'feeds'))
    } catch (error) {
      file.close()
      return { damaged: `The feeds folder cannot be opened: ${String(error)}` }
    }
    return { registry, key, devices, wake, file, feeds }
  } catch (error) {
    file?.close()
    if (!(error instanceof StorageError)) throw error
    return { damaged: error.message }
  }
}

// The workflows take up their open runs at the start, while their flag is on. A file that
// cannot be read is left to be looked at: the boards start all the same.
function workflows_open(registry: BoardRegistry, home: string): void {
  assert(path.isAbsolute(home), 'the switches are read from a definite place')

  // Asked before each start, so a switch off holds from the next one, with nothing restarted.
  registry.workflows_on = () => feature_is_on('workflows', home)

  if (!registry.workflows_on()) return

  try {
    registry.workflows()
  } catch (error) {
    if (!(error instanceof StorageError)) throw error

    console.error(`${error.message} Workflows wait until it is fixed.`)
  }
}

// A start pressed as the board went down is taken up again. A file that cannot be read is said
// when a page asks for it: the boards start all the same.
function starts_open(registry: BoardRegistry, home: string): void {
  assert(path.isAbsolute(home), 'the switches are read from a definite place')

  if (!feature_is_on('starts', home)) return

  try {
    registry.starts()
  } catch (error) {
    if (!(error instanceof StorageError)) throw error

    console.error(`${error.message} Agents offered on other boards wait until it is fixed.`)
  }
}

// A deleted board's folder goes with its data. A folder that cannot be removed is left: the
// board is deleted all the same, and its agents have left it.
function folder_gone(home: string, id: string): void {
  try {
    folder_remove(home, id)
  } catch (error) {
    console.error(`The folder of deleted board ${id} was left: ${String(error)}`)
  }
}

type BoardServeOptions = ServerRunOptions & {
  static_files: ReturnType<typeof static_files_load>
}

async function board_serve(options: BoardServeOptions): Promise<ServerRunResult> {
  assert(Number.isInteger(options.port), 'port is an integer')
  const on_fatal = (error: Error) => {
    server_state_release(options.data_directory)
    console.error(error.stack ?? error.message)
    process.exit(1)
  }
  const opened = storage_open(options, on_fatal)

  if ('damaged' in opened) return { kind: 'storage_damaged', message: opened.damaged }

  const { registry, key, wake, file, feeds } = opened
  const pairing = pairing_create(pairing_host(), options.port)
  const work = new HttpWork()
  const handshake: { keep: HandshakeKeep | null } = { keep: null }
  const shared = {
    home_file: file,
    work,
    registry,
    wake,
    machine_key: key,
    prepare_binding: binding_archive(options.data_directory, () => registry.bindings_live()),
    // All interfaces: the iPad reaches the board over the local network.
    hostname: '0.0.0.0',
    static_files: options.static_files,
    pairing,
    tailnet_address: tailnet_discovery(),
    secure_origin: secure_discovery(),
    canvas_license: license_read(options.data_directory),
    handshake_origin: () => handshake.keep?.origin() ?? null,
    telemetry: new TelemetryStore({
      directory: path.join(options.data_directory, 'telemetry'),
      now_ms: time_real.now_ms,
      log: (line) => console.error(line),
    }),
    voice_keep: new VoiceKeep({
      directory: path.join(options.data_directory, 'telemetry', 'voice'),
      blob_root: options.data_directory,
      now_ms: time_real.now_ms,
      log: (line) => console.error(line),
      on: () => file.setting_get('voice_keep') !== 'off',
    }),
    feeds,
    on_fatal,
  }
  let server
  const prior_keep = voice_keep_current()
  try {
    server = await server_start({ ...shared, port: options.port })
  } catch (error) {
    shared.feeds.close()
    file.close()
    if (voice_keep_current() === shared.voice_keep) voice_keep_install(prior_keep)
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    void wake.close().catch(on_fatal)
    registry.close()
    return { kind: 'port_busy' }
  }
  // Agents asleep have no process: the board keeps them on and starts one when it is asked.
  // Opened once the server listens so recovery wakes reach a live port and port_busy spawns none.
  new AgentsAsleep(path.join(options.data_directory, 'agents'), registry, key, agent_wake).open()
  sweep_install(options.data_directory, registry, work, shared.voice_keep, on_fatal)
  handshake.keep = shared.canvas_license ? handshake_open(options, shared) : null
  const servers = () => [server, ...(handshake.keep?.servers() ?? [])]
  shutdown_install(options.data_directory, servers, work, wake, registry, file, shared.feeds,
    shared.telemetry, shared.voice_keep, prior_keep, on_fatal)
  assert(pairing.url.includes(`:${options.port}/`), 'the QR code carries the real port')
  return { kind: 'serving', pairing, port: options.port }
}

type Server = Awaited<ReturnType<typeof server_start>>

// The handshake server, which reaches this Mac from any network, is opened only where the board has
// a tldraw key: without one the canvas is blank on any https address, the handshake server's as
// well.
function handshake_open(
  options: ServerRunOptions,
  shared: Omit<ServerOptions, 'port' | 'tls'> & { home_file: HomeFile },
): HandshakeKeep {
  assert(Boolean(shared.canvas_license), 'a handshake server opens only for a board with its key')
  assert(path.isAbsolute(options.data_directory), 'the handshake server is kept beside the boards')
  const files = app_files(shared.static_files)
  const log = (line: string) => console.error(line)
  // Made here, with the tally of how its meetings end kept beside the boards. Lines left by a
  // server this process ran before are not this one's.
  direct_peers_forget()
  // The home router is asked for ways in without the person's doing (their word, 2026-12-11:
  // it happens by itself): a port of theirs is open to the internet only for as long as a
  // device's meeting lasts. YINK_WAY_IN=0 asks the router for nothing.
  const asked = process.env.TLDRAW_SYNC_WAY_IN !== '0'
  const ways = new PortMap(port_map_deps(
    log, options.data_directory, shared.home_file, shared.registry.clock(),
  ))
  ways_held = ways
  // What a computer that fell left open on the router is given back before anything is asked,
  // and also where no more are to be asked for.
  void ways
    .recover()
    .then(() => (asked ? ways.look() : undefined))
    .catch((error: Error) => log(`way in: ${error.message.slice(0, 160)}`))
  const binary = native_program('rtc')
  const native = binary && rtc_compatible(binary)
  const told = direct_log_keep(options.data_directory, time_real.now_ms, log)
  direct_peers({
    time: shared.registry.clock(),
    tallied: tally_keep(options.data_directory, log),
    told, prune: told.prune,
    ...(asked ? { ways } : {}),
    ...(native && { rtc: () => rust_rtc(binary, 'network', true) }),
  })
  log(native ? 'direct: native peer' : 'direct: built-in peer')
  const generation = shared.registry.generation
  return handshake_keep({
    directory: options.data_directory,
    names: names_client(),
    time: shared.registry.clock(),
    app: app_id(files).then((id) => ({ id, generation })),
    listen: (relay_origin) =>
      server_start({ ...shared, hostname: '127.0.0.1', port: 0, relay_origin }),
    log: (line) => console.error(line),
    direct: () => direct_peers().able(),
  })
}

// The home router's ways in, for this process: given back when it stops.
let ways_held: PortMap | null = null
const ways_given_wait_ms = 500

function shutdown_install(
  root: string,
  servers: () => Server[],
  work: HttpWork,
  wake: BoardWake,
  registry: BoardRegistry,
  file: HomeFile,
  feeds: SqliteFeedStore,
  telemetry: TelemetryStore,
  voice_keep: VoiceKeep,
  prior_voice_keep: VoiceKeep | null,
  on_fatal: (error: Error) => void,
) {
  assert(path.isAbsolute(root), 'the board stops in its own data directory')
  assert(servers().length >= 1, 'the board serves at least plain http')
  let phase: 'accepting' | 'draining' | 'closing' = 'accepting'
  const stop = async () => {
    if (phase !== 'accepting') return

    phase = 'draining'
    const drained = work.close()
    const retired = direct_peers_forget()
    // Each meeting gave its way in back as it ended: the router is given a moment to hear it.
    const given = ways_held?.close_all().catch(() => undefined)
    const { promise, resolve } = Promise.withResolvers<void>()
    const time = registry.clock()
    const timer = time.timeout_set(resolve, ways_given_wait_ms)
    await Promise.race([given, promise])
    time.timeout_clear(timer)
    for (const server of servers()) void server.stop(true).catch(on_fatal)
    voice_keep_install(voice_keep)
    await Promise.all([drained, retired, wake.close()])
    for (;;) {
      const kept = telemetry.settled()
      const voice = voice_keep.settled()
      await Promise.all([kept, voice])
      if (telemetry.settled() === kept && voice_keep.settled() === voice) break
    }
    voice_keep_install(prior_voice_keep)
    phase = 'closing'
    feeds.close()
    registry.close()
    file.close()
    server_state_release(root)
    process.exit(0)
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => void stop().catch(on_fatal))
  }
}

// Once a minute the boards nobody has used for a while are closed (board_registry.ts), and the
// bindings of hosts that have left their boards go. Each is done at the start too.
const sweep_ms = 60_000

function sweep_install(
  root: string,
  registry: BoardRegistry,
  work: HttpWork,
  voice: VoiceKeep,
  on_fatal: (error: Error) => void,
): void {
  assert(path.isAbsolute(root), 'the sweep keeps to the data directory')
  assert(sweep_ms < board_idle_close_ms, 'a board closes soon after its time is up')
  const sweep = () => {
    if (work.closed) return
    registry.clock().timeout_set(sweep, sweep_ms, true)

    try {
      for (const failure of registry.boards_close_idle()) console.error(failure)

      bindings_prune(path.join(root, 'bindings'), registry.bindings_live())
      voice.tidy()
    } catch (error) {
      if (error instanceof AssertionError) return on_fatal(error)

      console.error(`The sweep of idle boards and old bindings failed: ${String(error)}`)
    }
  }
  sweep()
}

// Retain private, immutable files across lost responses, while their terms are held. Never
// recycle a pathname that an old listener might reopen. The bindings of terms no host holds go
// before another is counted, so the bound is met only by as many hosts as boards.
const bindings_count_max = 256

function binding_archive(root: string, live: () => ReadonlySet<string>): PrepareBinding {
  assert(path.isAbsolute(root), 'prepared bindings stay inside the private data root')
  return (revision, binding) => {
    assert(/^[0-9a-f]{64}$/.test(revision), 'a private file name is one exact term')
    const file = path.join(root, 'bindings', `${revision}.json`)
    const parent = binding_directory(file, true)
    bindings_prune(parent, live())
    const entries = fs.opendirSync(parent)

    try {
      let count = 0
      while (entries.readSync() !== null) {
        if (++count >= bindings_count_max) throw new BindingArchiveFull()
      }
    } finally {
      entries.closeSync()
    }

    binding_install(file, binding)
  }
}

// Sixty-four random bits, so an id cannot be guessed from another or from the time.
function board_id_random(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const id = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert(id.length === 16, 'an id is sixteen hex digits')
  return id
}
