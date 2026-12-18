// The boundary of a native update. Run the real launcher, installer and readers with a
// private home. No network, service manager, running board or wait for a progress row.
import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { yink_env } from '../runtime/yink_env'
import { BoardEvents } from '../server/board_events'
import { FollowStore } from '../server/follow_store'
import { disk_open, envelope_encode } from '../server/storage'
import { follow_patch_valid } from '../shared/follow_state'
import { update_record_read, update_record_write } from './update'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const unrelated = 'test-session-value'
// Never the number of the tree under test: an update to the number it is on has nothing to do.
const version = '999.0.0'

function fixture(custom = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-updater-'))
  roots.push(root)
  const home = path.join(root, 'installed board')
  const data = custom ? path.join(root, 'my boards') : path.join(home, 'data')
  const file = path.join(home, 'settings.json')
  const current = path.join(home, 'current')
  // The runner's path can contain the port digits, especially in Bun's per-process tmpdir.
  const paths = [root, process.execPath, import.meta.dir].join(':')
  const port = ['8137', '18463', '29176', '41029'].find(value => !paths.includes(value))
  if (!port) throw Error('expected a distinct fixture port')
  const settings = {
    TLDRAW_LICENSE_KEY: 'test-license-value',
    YINK_VOICE_KEY: 'test-voice-value',
    TLDRAW_SYNC_WAY_IN: 'test-legacy-value',
    YINK_EXTRA: "test value 'quoted' $HOME\nsecond line",
    YINK_PORT: port,
  }
  const env = {
    HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', YINK_HOME: home,
    BOARD_DATA_DIR: custom ? data : undefined, OTHER_SESSION: unrelated, ...settings,
  }
  fs.mkdirSync(path.join(home, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(home, 'package.json'), '{ "name": "yink", "version": "1.0.0" }')
  fs.writeFileSync(path.join(home, 'lib/yink.mjs'), 'console.log("old")')
  return { root, home, data, file, current, env, settings }
}

type Fixture = ReturnType<typeof fixture>

// Isolate the platform calls. Bun's node:child_process uses Bun.spawn underneath. Observe
// the final argv and environment, including the retry when the Linux service declines.
const launch_probe = `
  import { mock } from 'bun:test'
  import fs from 'node:fs'
  const root = process.env.YINK_HOME
  const exists = fs.existsSync
  fs.existsSync = name => name === '/run/systemd/system' || exists(name)
  mock.module('./board_process', () => ({
    repo_root: root, cli_entry: root + '/lib/yink.mjs',
    data_directory: () => process.env.BOARD_DATA_DIR,
  }))
  if ((await import('./board_process')).repo_root !== root) throw Error('expected private home')
  const calls = []
  const installing = process.env.TLDRAW_SYNC_INSTALL_URL !== undefined
  Bun.spawn = ({ cmd, env, onExit }) => {
    const file = root + '/settings.json'
    calls.push({
      argv: cmd, env: { ...(env ?? process.env) },
      ready: exists(file) && (fs.statSync(file).mode & 0o777) === 0o600,
    })
    const child = { pid: 1, unref() {} }
    queueMicrotask(() => onExit(child, cmd[0] === 'systemd-run' ? 1 : 0, null, null))
    return child
  }
  const { update_launch, update_main } = await import('./update')
  if (installing) {
    if (await update_main(['--from-board']) !== 0) throw Error('installer failed')
  } else {
    if (update_launch() !== undefined) throw Error('launch is synchronous')
    await new Promise(resolve => setImmediate(resolve))
  }
  console.log(JSON.stringify(calls))
`

function processes(env: NodeJS.ProcessEnv) {
  const run = Bun.spawnSync([process.execPath, '-e', launch_probe], {
    cwd: import.meta.dir, env, timeout: 5000,
  })
  expect(run.exitCode, run.stderr.toString()).toBe(0)
  return JSON.parse(run.stdout.toString()) as {
    argv: string[], env: NodeJS.ProcessEnv, ready: boolean
  }[]
}

function launch(board: Fixture) {
  const calls = processes(board.env)
  expect(calls).toHaveLength(process.platform === 'linux' ? 2 : 1)
  if (process.platform === 'linux') expect(calls[0]!.argv[0]).toBe('systemd-run')
  for (const call of calls) expect(call.argv.slice(-2)).toEqual(['update', '--from-board'])
  return calls
}

test('the update process and detached retry carry only a reference to settings', () => {
  const board = fixture()
  for (const { argv, env } of launch(board)) {
    for (const value of [...Object.values(board.settings), board.data, unrelated]) {
      expect(argv.some(word => word.includes(value))).toBe(false)
      expect(Object.values(env)).not.toContain(value)
    }
  }
})

test('the installer also gets settings by file, including the download address', () => {
  const board = fixture()
  const latest = path.join(board.root, 'latest')
  const script = path.join(board.root, 'private-install')
  fs.writeFileSync(latest, version)
  fs.writeFileSync(script, 'exit 0')
  const calls = processes({
    ...board.env, TLDRAW_SYNC_INSTALL_URL: 'file://' + script,
    TLDRAW_SYNC_RELEASES_URL: 'file://' + latest,
  })
  expect(calls.length).toBeGreaterThan(0)
  for (const { argv, env, ready } of calls) {
    for (const value of [script, ...Object.values(board.settings), board.data]) {
      expect(argv.some(word => word.includes(value))).toBe(false)
      expect(Object.values(env).some(word => word?.includes(value))).toBe(false)
    }
    expect(ready).toBe(true)
  }
  expect(update_record_read(board.data)).toMatchObject({ state: 'done', to: version })
})

test('one private file is ready before launch and restores the effective settings', () => {
  const board = fixture()
  for (const call of launch(board)) expect(call.ready).toBe(true)
  expect(fs.lstatSync(board.file).isFile()).toBe(true)
  expect(fs.readdirSync(board.home).sort()).toEqual(['lib', 'package.json', 'settings.json'])
  const text = fs.readFileSync(board.file, 'utf8')
  expect(text).not.toContain(unrelated)
  expect(JSON.parse(text)).toMatchObject({ ...board.settings, BOARD_DATA_DIR: board.data })
  const env: NodeJS.ProcessEnv = {}
  expect(load(env, board.home)).toBeUndefined()
  expect(env).toMatchObject({ ...board.settings, BOARD_DATA_DIR: board.data })
})

// yink_env(env, package_root) reads the stable home's settings before normalizing aliases.
// A flat install and a command reached through current have the same home.
const load: (env: NodeJS.ProcessEnv, package_root: string) => void = yink_env

test('a command reached through the link uses the same home, retaining explicit overrides', () => {
  const { home, current, file, data, settings } = fixture()
  const release = path.join(home, 'releases', 'one')
  fs.mkdirSync(release, { recursive: true })
  fs.symlinkSync(release, current)
  const saved = { ...settings, BOARD_DATA_DIR: data }
  fs.writeFileSync(file, JSON.stringify(saved), { mode: 0o600 })
  const env: NodeJS.ProcessEnv = { YINK_WAY_IN: 'override' }
  load(env, fs.realpathSync(current))
  expect(env).toMatchObject({
    BOARD_DATA_DIR: data, YINK_PORT: settings.YINK_PORT, TLDRAW_SYNC_WAY_IN: 'override',
    TLDRAW_SYNC_VOICE_KEY: settings.YINK_VOICE_KEY, TLDRAW_LICENSE_KEY: settings.TLDRAW_LICENSE_KEY,
  })
  expect(env.YINK_EXTRA).toBe(settings.YINK_EXTRA)
})

// A small numbered release. Its command identifies the actual build selected by either
// launcher, without starting a board. As in release.yml, the archive has one top folder.
function package_make(root: string, number: string) {
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(root, 'dist'))
  fs.mkdirSync(path.join(root, 'tools'))
  const pkg = JSON.stringify({ name: 'yink', version: number }, null, 2)
  fs.writeFileSync(path.join(root, 'package.json'), pkg)
  fs.writeFileSync(path.join(root, 'BUILD'), number[0]!.repeat(40) + '\n')
  fs.writeFileSync(path.join(root, 'dist/index.html'), number)
  const command = `
    import { yink_env } from '${path.resolve(import.meta.dir, '../runtime/yink_env.ts')}'
    import { data_directory } from '${path.resolve(import.meta.dir, 'board_process.ts')}'
    import path from 'node:path'
    yink_env(process.env, path.dirname(import.meta.dir))
    if (process.argv[2] === 'serve') {
      console.log(JSON.stringify({ data: data_directory(), port: process.env.YINK_PORT }))
    } else console.log('${number}')
  `
  fs.writeFileSync(path.join(root, 'lib/yink.mjs'), command)
  fs.symlinkSync('yink.mjs', path.join(root, 'lib/tldraw-sync.mjs'))
  fs.writeFileSync(path.join(root, 'lib/picture_copy_thread.mjs'), 'export {}')
  fs.writeFileSync(path.join(root, 'tools/hear.py'), '# speech')
}

const script = fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8')
const main = '\nmain "$@"'
const jobs = `
  uname() { echo "$platform"; }
  terminal() { return 1; }
  runtime_get() { printf '%s' "$runner" > "$tmp/runtime"; }
  archive_get() { tar -czf "$tmp/code.tar.gz" -C "$HOME" incoming; }
  docker_choose() { install_target=native; }
  docker_retire() { :; }
  board_stop() { : > "$HOME/stopped"; }
  port_used() { return 1; }
  board_up() { return 0; }
  signin_check() { :; }
  uv_get() { echo uv > "$tmp/uv"; }
  speech_fetch() { :; }
  loginctl() { :; }
  systemctl() { :; }
  launchctl() { :; }
  plutil() { :; }
  job() { row_add "$1"; shift; ( "$@" ); }
  rows_wait() { rows_shown=''; rows_result=complete; }

  # Observe the filesystem boundary. Refuse just this rename to interrupt publication.
  mv() {
    previous='' last=''
    for word do previous=$last; last=$word; done
    if [ "$last" = "$home/current" ]; then
      [ -L "$previous" ] && [ -f "$previous/lib/yink.mjs" ] || fail 'pending link'
      [ -f "$previous/dist/index.html" ] || fail 'pending page'
      if [ "$interrupt" = yes ]; then
        [ -L "$last" ] && [ "$(cat "$last/dist/index.html")" = 1.0.0 ] || fail 'old build'
        echo interrupted >> "$HOME/switches"
        return 1
      fi
      echo switch >> "$HOME/switches"
    fi
    command mv "$@"
  }
  main
`

function install(board: Fixture, platform = 'Linux', interrupt = 'no') {
  expect(script.trimEnd().endsWith(main)).toBe(true)
  const functions = script.slice(0, script.lastIndexOf(main))
  return Bun.spawnSync(['sh', '-c', functions + jobs], {
    cwd: board.root,
    env: { ...board.env, platform, interrupt, runner: process.execPath },
    timeout: 5000,
  })
}

function upgrading(number = version, custom = true) {
  const board = fixture(custom)
  package_make(path.join(board.root, 'incoming'), number)
  const record = { state: 'updating', from: '1.0.0', to: version, at_ms: 10 } as const
  update_record_write(record, board.data)
  return board
}

test('a package missing its command is refused before stopping the old board', () => {
  const board = upgrading()
  fs.unlinkSync(path.join(board.root, 'incoming/lib/yink.mjs'))
  expect(install(board).exitCode).toBe(1)
  expect(fs.existsSync(path.join(board.root, 'stopped'))).toBe(false)
  expect(fs.readFileSync(path.join(board.home, 'lib/yink.mjs'), 'utf8')).toContain('old')
})

for (const fault of ['page', 'version']) {
  test(`the staged ${fault} is checked before stopping the old board`, () => {
    const board = upgrading(fault === 'version' ? '1.0.0' : version)
    if (fault === 'page') fs.unlinkSync(path.join(board.root, 'incoming/dist/index.html'))
    expect(install(board).exitCode).toBe(1)
    expect(fs.existsSync(path.join(board.root, 'stopped'))).toBe(false)
    expect(fs.readFileSync(path.join(board.home, 'lib/yink.mjs'), 'utf8')).toContain('old')
    expect(fs.existsSync(board.current)).toBe(false)
  })
}

test('one link selects the checked command and page, including the first flat upgrade', () => {
  const board = upgrading(version, false)
  const { chat } = saved_chat(board.data, 'settings')
  const run = install(board)
  expect(run.exitCode, run.stderr.toString()).toBe(0)
  expect(fs.lstatSync(board.current).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(path.join(board.root, 'switches'), 'utf8')).toBe('switch\n')
  const target = fs.realpathSync(board.current)
  expect(path.dirname(target)).toBe(fs.realpathSync(path.join(board.home, 'releases')))
  expect(fs.readFileSync(path.join(target, 'dist/index.html'), 'utf8')).toBe(version)
  expect(service(board, 'Linux').found.data).toBe(board.data)
  expect(BoardEvents.open(disk_open(board.data)).chat()).toEqual(chat)
  for (const name of ['yink', 'tldraw-sync']) {
    const command = path.join(board.root, '.local/bin', name)
    const ran = Bun.spawnSync([command, 'test'], { env: { HOME: board.root } })
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    expect(ran.stdout.toString().trim()).toBe(version)
    expect(fs.realpathSync(path.join(board.home, 'lib', name + '.mjs'))).toBe(
      path.join(target, 'lib/yink.mjs'),
    )
  }
})

test('interruption at rename leaves the old link whole and the same update can retry', () => {
  const board = upgrading()
  const old = path.join(board.home, 'releases', 'one')
  package_make(old, '1.0.0')
  fs.symlinkSync('releases/one', board.current)
  const switches = path.join(board.root, 'switches')
  expect(install(board, 'Linux', 'yes').exitCode).not.toBe(0)
  expect(fs.readFileSync(switches, 'utf8')).toBe('interrupted\n')
  expect(fs.realpathSync(board.current)).toBe(fs.realpathSync(old))
  expect(fs.readFileSync(path.join(board.current, 'dist/index.html'), 'utf8')).toBe('1.0.0')
  expect(fs.readFileSync(path.join(board.current, 'lib/yink.mjs'), 'utf8')).toContain('1.0.0')
  const retry = install(board)
  expect(retry.exitCode, retry.stderr.toString()).toBe(0)
  expect(fs.readFileSync(switches, 'utf8')).toBe('interrupted\nswitch\n')
  expect(fs.readFileSync(path.join(board.current, 'dist/index.html'), 'utf8')).toBe(version)
  expect(fs.readFileSync(path.join(board.current, 'lib/yink.mjs'), 'utf8')).toContain(version)
})

// An earlier release's envelope, including a cleared draft and a read ahead of the board.
// Keep the bytes independent of today's validation and patch construction.
function saved_chat(data: string, place: string) {
  const disk = disk_open(data)
  const writer = 'tab_kept'
  const state = {
    version: 19,
    place: { board: null, place, page: null, chat_open: true, lane: null, seq: 4, writer },
    reads: { default: { all: 2, lanes: { Agent: 5 } } },
    drafts: {
      default: { text: 'still writing', seq: 15, writer },
      'default:Agent': { text: 'another lane', seq: 16, writer },
      '0123456789abcdef': { text: '', seq: 17, writer },
    },
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))
  const events = BoardEvents.open(disk)
  const message = events.say('00000000-0001-7000-8000-000000000001', 'already sent', 10)
  expect(message).toMatchObject({ text: 'already sent', answer_seq: 1 })
  return { state, chat: events.chat() }
}

for (const place of ['settings', 'packs', 'another-retired-place']) {
  test(`reopening ${place} keeps the whole conversation through the next edit`, () => {
    const { data } = fixture()
    const { state, chat } = saved_chat(data, place)
    const valid = place === 'settings'
    const patch = { kind: 'place', board: null, writer: 'tab_next', place } as const
    expect(follow_patch_valid(patch)).toBe(valid)
    const store = new FollowStore(disk_open(data))
    expect(store.read()).toEqual({
      ...state, place: { ...state.place, place: valid ? place : null },
    })
    const edit = store.apply({ ...patch, place: 'home' })
    expect(edit.changed).toBe(true)
    const disk = disk_open(data)
    expect(new FollowStore(disk).read()).toEqual({
      ...state, version: 20, place: { ...state.place, place: 'home', writer: 'tab_next', seq: 5 },
    })
    expect(BoardEvents.open(disk).chat()).toEqual(chat)
  })
}

// Read the simple words written for these paths (no quotes or XML metacharacters).
function service(board: Fixture, platform: string) {
  const linux = platform === 'Linux'
  const service = linux ? '.config/systemd/user/tldraw-sync.service'
    : 'Library/LaunchAgents/com.tldraw-sync.board.plist'
  const text = fs.readFileSync(path.join(board.root, service), 'utf8')
  const line = linux ? /^ExecStart=(.+)$/m.exec(text)?.[1]
    : /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1]
  if (!line) throw Error('missing service command')
  const words = linux ? /"([^"]+)"|([^\s]+)/g : /<string>([^<]+)<\/string>/g
  const argv = Array.from(line.matchAll(words), match => (match[1] ?? match[2])!)
  expect(argv[0]).toBe(process.execPath)
  expect(argv[2]).toBe('serve')
  const run = Bun.spawnSync(argv, {
    cwd: board.home, env: { HOME: board.root, PATH: board.env.PATH }, timeout: 5000,
  })
  expect(run.exitCode, run.stderr.toString()).toBe(0)
  return { text, found: JSON.parse(run.stdout.toString()) }
}

for (const platform of ['Linux', 'Darwin']) {
  test(`${platform} service reopens the same boards, port and update record at login`, () => {
    const board = upgrading()
    const { settings } = board
    const { chat, state } = saved_chat(board.data, 'packs')
    const run = install(board, platform)
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    const { text, found } = service(board, platform)
    expect(found).toEqual({ data: board.data, port: settings.YINK_PORT })
    for (const value of [...Object.values(settings), board.data]) expect(text).not.toContain(value)
    expect(fs.statSync(board.file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(fs.readFileSync(board.file, 'utf8'))).toMatchObject({
      ...settings, BOARD_DATA_DIR: board.data,
    })
    expect(update_record_read(found.data)).toMatchObject({ state: 'updating', to: version })
    const disk = disk_open(found.data)
    expect(BoardEvents.open(disk).chat()).toEqual(chat)
    expect(new FollowStore(disk).read()).toEqual({
      ...state, place: { ...state.place, place: null },
    })
  })
}

// A flat install of 1.13.0, or of 0.5.0. Its command can only find the boards by BOARD_DATA_DIR.
// Simulate the manager's start and the replies from each service, including a bad start.
function round_trip(fault = '', old = '1.13.0') {
  const board = upgrading()
  const { home, root } = board
  const data = path.join(root, "Rae's boards & notes")
  board.data = data
  board.env.BOARD_DATA_DIR = data
  fs.mkdirSync(path.join(home, 'dist'))
  fs.writeFileSync(path.join(home, 'dist/index.html'), old)
  fs.writeFileSync(path.join(home, 'package.json'), `{ "name": "yink", "version": "${old}" }`)
  fs.writeFileSync(path.join(home, 'lib/yink.mjs'), `
    if (process.argv[2] === 'session-list') {
      if (process.env.BOARD_DATA_DIR !== ${JSON.stringify(data)}) process.exit(1)
      console.log('default')
      if (process.env.fault !== 'empty') console.log('0123456789abcdef')
    }
  `)
  fs.writeFileSync(path.join(root, 'incoming/lib/yink.mjs'), `
    if (process.argv[2] === 'session-list') console.log('default\\n0123456789abcdef')
  `)
  const shell = script.slice(0, script.lastIndexOf(main)) + jobs.slice(0, jobs.lastIndexOf('main'))
  const run = (target: string, folder = home) => Bun.spawnSync(['sh', '-c', shell + `
    board_stop() { echo stopped > "$HOME/running"; }
    systemctl() {
      case "$2" in
        restart|start) cat "$home/current/dist/index.html" > "$HOME/running" ;;
      esac
    }
    board_up() { [ "$fault" != timeout ] || [ "$(cat "$HOME/running")" != "$old" ]; }
    main "$target"
  `], {
    cwd: root, timeout: 5000,
    env: { ...board.env, platform: 'Linux', runner: process.execPath, interrupt: 'no',
      YINK_HOME: folder, target, fault, old },
  })
  const first = run('')
  expect(first.exitCode, first.stderr.toString()).toBe(0)
  const previous = fs.realpathSync(board.current)
  update_record_write({ state: 'updating', from: version, to: old, at_ms: 20 }, data)
  const back = run(old)
  const running = fs.readFileSync(path.join(root, 'running'), 'utf8')
  return { ...board, back, previous, running, run }
}

// Rollback SameHome: the manager starts the old release on the original folder and port.
for (const old of ['1.13.0', '0.5.0']) {
  test(`return to ${old} without a download, then update again in the same folder`, () => {
    const { back, running, current, data, root, run, settings } = round_trip('', old)
    expect(back.exitCode, back.stderr.toString()).toBe(0)
    expect(running).toBe(old)
    const file = path.join(root, '.config/systemd/user/tldraw-sync.service')
    const unit = fs.readFileSync(file, 'utf8')
    expect(unit).toContain(`serve --port ${settings.YINK_PORT}`)
    expect(unit).toContain(`Environment="BOARD_DATA_DIR=${data}"`)
    const list = Bun.spawnSync([path.join(root, '.local/bin/yink'), 'session-list', '--quiet'], {
      env: { HOME: root },
    })
    expect(list.stdout.toString()).toBe('default\n0123456789abcdef\n')
    update_record_write({ state: 'updating', from: old, to: version, at_ms: 30 }, data)
    // The old release gives the installer its own real package directory as YINK_HOME.
    const forward = run('', fs.realpathSync(current))
    expect(forward.exitCode, forward.stderr.toString()).toBe(0)
    expect(fs.readFileSync(path.join(current, 'dist/index.html'), 'utf8')).toBe(version)
  })
}

for (const fault of ['timeout', 'empty']) {
  const failure = fault === 'timeout' ? 'times out' : 'opens only the default board'
  test(`if 1.13.0 ${failure}, Yink restores the service and names the data folder`, () => {
    const { back, previous, running, current, data, root } = round_trip(fault)
    expect(back.exitCode).not.toBe(0)
    expect(back.stderr.toString()).toContain('untouched')
    expect(back.stderr.toString()).toContain(data)
    expect(fs.realpathSync(current)).toBe(previous)
    expect(running).toBe(version)
    const file = path.join(root, '.config/systemd/user/tldraw-sync.service')
    const unit = fs.readFileSync(file, 'utf8')
    expect(unit).not.toContain('BOARD_DATA_DIR')
  })
}
