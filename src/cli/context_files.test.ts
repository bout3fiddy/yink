import { expect, test } from 'bun:test'
import fs from 'node:fs'
import { Clock } from '../simulation/outside/clock'
import { Files } from '../simulation/outside/files'
import { FilesApi, type Caller } from '../simulation/outside/files_api'
import { text_write } from './context_files'

const file = '/home/person/tldraw-sync/features.json'
const words = '{"workflows": true, "sketches": false}\n'
const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
  'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
  'unlinkSync']

function written_whole(ending: (files: Files) => void): string {
  const now_ms = 1_000_000
  const files = new Files(() => now_ms, 501)
  const caller: Caller = {
    uid: 501,
    gone: false,
    umask: 0o022,
    cwd: '/',
    check: () => {},
    changing: () => {},
    changed: () => {},
    output: () => {},
  }
  const owner = { gone: false, enter: (run: () => void) => run() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const sim = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  files.make_file(file, '{"workflows": true}\n', 0o600, 501)
  const held = new Map<string, unknown>()

  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }

  try {
    text_write(file, words)
    ending(files)
    return String((sim.readFileSync as (at: string, how: string) => string)(file, 'utf8'))
  } finally {
    for (const [name, call] of held) real[name] = call
  }
}

test('words Yink saves are still saved when the power goes at once', () => {
  expect(written_whole((files) => files.power_cut(() => 0))).toBe(words)
})

test('the saved words stand when the disk wrote them out on its own', () => {
  expect(written_whole((files) => files.shut_down())).toBe(words)
})

test('stale host temporary files do not stay in a board folder', async () => {
  const { spawnSync } = await import('node:child_process')
  const os = await import('node:os')
  const path = await import('node:path')
  const { board_write, folder_ensure, note_write } = await import('./board_context')
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'context-temps-')))
  const gone_ms = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)

  try {
    const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    const brief = path.join(folder, 'brief.md')
    board_write(folder, brief, 'The board now.\n')
    note_write(folder, 'page:Plan', 'The plan.')
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    const stale_brief = `${brief}.${dead}.tmp`
    const stale_note = path.join(folder, 'pages', `Plan.md.${dead}.tmp`)
    const stale_words = path.join(folder, 'AGENTS.md.0123456789abcdef.tmp')
    const live = `${brief}.${process.pid}.tmp`
    const agent = path.join(folder, 'notes.md.123.tmp')
    for (const file of [stale_brief, stale_note, stale_words, live, agent]) {
      fs.writeFileSync(file, 'half\n')
    }
    for (const file of [stale_brief, stale_note, stale_words]) {
      fs.utimesSync(file, gone_ms, gone_ms)
    }

    folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')

    expect(fs.existsSync(stale_brief)).toBe(false)
    expect(fs.existsSync(stale_note)).toBe(false)
    expect(fs.existsSync(stale_words)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(agent)).toBe(true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('sweeping a board folder never reaches outside files through its pages link', async () => {
  const { spawnSync } = await import('node:child_process')
  const { spyOn } = await import('bun:test')
  const os = await import('node:os')
  const path = await import('node:path')
  const { folder_ensure } = await import('./board_context')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'context-pages-link-')))
  const home = path.join(root, 'home')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(home)
  fs.mkdirSync(outside)
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
  const pages = path.join(folder, 'pages')
  const dead = spawnSync(process.execPath, ['-e', '']).pid
  const victim = path.join(outside, `Plan.md.${dead}.tmp`)
  fs.writeFileSync(victim, 'outside the board folder\n')
  const real = fs.lstatSync
  let swapped = false
  const swap = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
    const seen = (real as (...a: unknown[]) => fs.Stats)(...args)
    if (!swapped && args[0] === pages) {
      swapped = true
      fs.renameSync(pages, path.join(root, 'pages away'))
      fs.symlinkSync(outside, pages)
    }
    return seen
  }) as typeof fs.lstatSync)

  try {
    folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics')
    expect(swapped).toBe(true)
    expect(fs.existsSync(victim)).toBe(true)
    expect(fs.lstatSync(pages).isDirectory()).toBe(true)
  } finally {
    swap.mockRestore()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('board files are neither read nor written through a link at boards', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { board_read, board_write } = await import('./context_files')
  const { folder_bare, folder_ensure, folder_find, folder_remove } = await import(
    './board_context'
  )
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'boards-link-')))
  const home = path.join(root, 'home')
  const outside = path.join(root, 'outside')
  const id = 'acc4ecca1f00000c'
  const name = `Mechanics (${id})`

  try {
    fs.mkdirSync(home)
    fs.mkdirSync(path.join(outside, name, 'pages'), { recursive: true })
    fs.writeFileSync(path.join(outside, name, 'pages', 'Plan.md'), 'Outside note.\n')
    fs.symlinkSync(outside, path.join(home, 'boards'))
    const raw = path.join(home, 'boards', name)
    const file = path.join(raw, 'pages', 'Plan.md')

    expect(board_read(raw, file, 1000)).toBeNull()
    expect(() => board_write(raw, file, 'Mine.\n')).toThrow('is a link')
    expect(fs.readFileSync(file, 'utf8')).toBe('Outside note.\n')
    expect(folder_find(home, id)).toBeNull()
    expect(() => folder_ensure(home, id, 'Mechanics')).toThrow('is a link')
    expect(folder_bare(home, id, 'Mechanics')).toBeNull()
    expect(folder_remove(home, id)).toBe(false)
    expect(fs.readdirSync(path.join(outside, name)).sort()).toEqual(['pages'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('board files are read and written in their own ordinary folder', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { board_read, board_write } = await import('./context_files')
  const { folder_ensure, note_read, note_write } = await import('./board_context')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'boards-own-')))
  const id = 'acc4ecca1f00000c'

  try {
    const { folder } = folder_ensure(root, id, 'Mechanics')
    const file = path.join(folder, 'brief.md')
    board_write(folder, file, 'The board now.\n')
    expect(board_read(folder, file, 1000)).toBe('The board now.\n')
    note_write(folder, 'Plan', 'The plan.')
    expect(note_read(folder, 'Plan')).toBe('The plan.')
    fs.chmodSync(path.join(root, 'boards'), 0o775)
    expect(folder_ensure(root, id, 'Mechanics').created).toBe(false)
    fs.rmSync(path.join(folder, 'folders.txt'))
    fs.symlinkSync('../project', path.join(folder, 'code'))
    folder_ensure(root, id, 'Mechanics')
    expect(fs.readFileSync(path.join(folder, 'folders.txt'), 'utf8')).toBe(
      `? ${path.join(root, 'boards', 'project')}\n`,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer settings partial is never written through a link', async () => {
  const { install_script_durable } = await import('./context_files')
  const os = await import('node:os')
  const path = await import('node:path')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-partial-'))
  try {
    const home = path.join(root, 'home')
    const settings = path.join(home, 'settings.json')
    const outside = path.join(root, 'outside.txt')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(outside, 'kept outside\n', { mode: 0o600 })
    const commands = `
      settings_file=${settings}
      data=${root}/data
      port=7357
      voice_key=sk-secret-0123456789abcdef
      mkdir -p "$(dirname "$settings_file")"
      ln -s ${outside} "$settings_file.$$.partial"
      settings_write
    `
    const ran = Bun.spawnSync(['sh', '-c', functions + '\n' + commands], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    })
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    expect(fs.readFileSync(outside, 'utf8')).toBe('kept outside\n')
    expect(fs.lstatSync(settings).isSymbolicLink()).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a command reached through a link or second name', async () => {
  const { install_script_durable } = await import('./context_files')
  const os = await import('node:os')
  const path = await import('node:path')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-command-link-')))
  const make = (name: string, linked: string) => {
    const pkg = path.join(root, name)
    const outside = path.join(root, `${name}-outside`)
    const lib = path.join(pkg, 'lib')
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    fs.writeFileSync(path.join(outside, 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(outside, 'worker.mjs'), 'export {}\n')
    if (linked === 'folder') {
      fs.symlinkSync(outside, lib)
      return pkg
    }
    fs.mkdirSync(lib, { recursive: true })
    const command = path.join(lib, 'yink.mjs')
    if (linked === 'hard') fs.linkSync(path.join(outside, 'yink.mjs'), command)
    else if (linked === 'leaf') fs.symlinkSync(path.join(outside, 'yink.mjs'), command)
    else {
      fs.writeFileSync(command, "import './worker.mjs'\n")
      const worker = path.join(lib, 'worker.mjs')
      if (linked === 'worker') fs.symlinkSync(path.join(outside, 'worker.mjs'), worker)
      else if (linked === 'worker-hard') fs.linkSync(path.join(outside, 'worker.mjs'), worker)
      else fs.writeFileSync(worker, 'export {}\n')
    }
    return pkg
  }
  const checked = (pkg: string) => {
    const tmp = path.join(root, `${path.basename(pkg)}-tmp`)
    fs.mkdirSync(tmp, { recursive: true })
    const commands = ['tty=no', `tmp=${JSON.stringify(tmp)}`, `pkg=${JSON.stringify(pkg)}`,
      'data=', 'package_check "$pkg"'].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(checked(make('plain', 'plain'))).toBe(0)
    const alias = make('alias', 'plain')
    fs.symlinkSync('yink.mjs', path.join(alias, 'lib', 'tldraw-sync.mjs'))
    expect(checked(alias)).toBe(0)
    const alias_out = make('alias-out', 'plain')
    fs.symlinkSync(path.join(root, 'alias-out-outside', 'yink.mjs'),
      path.join(alias_out, 'lib', 'tldraw-sync.mjs'))
    expect(checked(alias_out)).toBe(1)
    const linked = ['leaf', 'folder', 'hard', 'worker', 'worker-hard']
    expect(linked.map((kind) => checked(make(kind, kind)))).toEqual([1, 1, 1, 1, 1])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer keeps the board log in the configured data folder', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-log-'))
  const home_data = path.join(root, 'installed', 'data')
  const data = path.join(root, 'boards-data')
  const run = (commands: string) =>
    Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      cwd: root, env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 10_000,
    })
  try {
    fs.mkdirSync(home_data, { recursive: true })
    fs.mkdirSync(data)
    fs.chmodSync(data, 0o755)
    fs.writeFileSync(path.join(home_data, 'server.log'), 'stray place\n')
    fs.writeFileSync(path.join(data, 'server.log'), 'real board reason\n')
    const base = `
      curl() { return 7; }
      sleep() { :; }
      systemctl() { return 0; }
      loginctl() { return 0; }
      tmp=$HOME/tmp; rows=$tmp/rows; mkdir -p "$rows/1"; row=1
      os=linux; unit=tldraw-sync.service; label=com.tldraw-sync.board; domain=gui/0
      home=${root}/installed; data=${data}; runtime=/bin/true; entry=$home/lib/yink.mjs
      bin=/bin; port=49199
      agent=$HOME/config/tldraw-sync.service; settings_file=$home/settings.json
      board_path=/usr/bin
    `
    const kept = run(`${base}\nboard_keep`)
    expect(kept.exitCode).not.toBe(0)
    expect(kept.stdout.toString()).toContain('real board reason')
    expect(kept.stdout.toString()).not.toContain('stray place')
    expect(fs.statSync(data).mode & 0o777).toBe(0o700)
    const unit = fs.readFileSync(path.join(root, 'config', 'tldraw-sync.service'), 'utf8')
    expect(unit).toContain(`${data}/server.log`)
    expect(unit).not.toContain(`${home_data}/server.log`)
    const tmp = path.join(root, 'restore-tmp')
    fs.mkdirSync(tmp)
    const old_unit =
      `[Service]\nStandardOutput=append:${home_data}/server.log\n` +
      `StandardError=append:${home_data}/server.log\n`
    fs.writeFileSync(path.join(tmp, 'service'), old_unit)
    const agent = path.join(root, 'restored.service')
    const restored = run(`
      ${base}
      tmp=${tmp}
      agent=${agent}
      restore=yes
      discard_stage=no
      stage=''
      old_link=''
      target_version=''
      board_stop() { :; }
      board_up() { return 0; }
      install_finish
    `)
    expect(restored.exitCode, restored.stderr.toString()).toBe(0)
    const kept_unit = fs.readFileSync(agent, 'utf8')
    expect(kept_unit).toContain(`StandardOutput=append:${data}/server.log`)
    expect(kept_unit).not.toContain(`${home_data}/server.log`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a downloaded release cannot write through a staging link to an outside file', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-stage-link-')))
  try {
    const outside = path.join(root, 'outside.txt')
    fs.writeFileSync(outside, 'keep this file whole\n', { mode: 0o600 })
    const build = path.join(root, 'build', 'pkg')
    fs.mkdirSync(path.join(build, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(build, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(build, 'package.json'), '{"name":"yink","version":"2.2.0"}\n')
    fs.writeFileSync(path.join(build, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(build, 'dist', 'index.html'), '<!doctype html>\n')
    fs.writeFileSync(path.join(build, 'dist', 'demo.html'), '<!doctype html>\n')
    fs.symlinkSync(outside, path.join(build, '.staging'))
    const archive = path.join(root, 'yink.tar.gz')
    const pack = Bun.spawnSync(['tar', '-czf', archive, '-C', path.join(root, 'build'), 'pkg'])
    expect(pack.exitCode, pack.stderr.toString()).toBe(0)
    const home = path.join(root, 'home')
    const tmp = path.join(root, 'tmp')
    const rows = path.join(tmp, 'rows')
    fs.mkdirSync(path.join(rows, '1'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'runtime'), '/bin/true')
    fs.mkdirSync(home, { recursive: true })
    const commands = `
      curl() {
        while [ $# -gt 0 ]; do
          if [ "$1" = -o ]; then cp ${JSON.stringify(archive)} "$2"; shift 2; else shift; fi
        done
        return 0
      }
      sleep() { :; }
      systemctl() { return 0; }
      loginctl() { return 0; }
      tmp=${JSON.stringify(tmp)}
      rows=${JSON.stringify(rows)}
      row=1
      home=${JSON.stringify(home)}
      data=${JSON.stringify(path.join(root, 'data'))}
      os=linux
      ear=no
      voice=here
      install_target=native
      container=''
      agent=${JSON.stringify(path.join(root, 'no-agent'))}
      settings_file=${JSON.stringify(path.join(home, 'settings.json'))}
      bin=${JSON.stringify(path.join(root, 'bin'))}
      board_path=/usr/bin
      target_version=2.2.0
      install_flags=''
      job() { shift; "$@"; }
      runtime_get() { :; }
      uv_get() { :; }
      rows_wait() { :; }
      install_native
    `
    const ran = Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      cwd: root, env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, timeout: 15_000,
    })
    expect(ran.exitCode, ran.stderr.toString()).toBe(1)
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep this file whole\n')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a config file is not written into a folder other users can write', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { config_file_write } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'config-write-open-')))
  const folder = path.join(root, 'tldraw-sync')
  const file = path.join(folder, 'voice.toml')
  try {
    fs.mkdirSync(folder, { mode: 0o700 })
    expect(config_file_write(file, 'hear = "here"\n')).toBe(true)
    fs.rmSync(file)
    fs.chmodSync(folder, 0o777)
    expect(config_file_write(file, 'hear = "groq"\nkey = "gsk_0123456789abcdef"\n')).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
    fs.chmodSync(folder, 0o700)
    fs.chmodSync(root, 0o777)
    expect(config_file_write(file, 'hear = "here"\n')).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
  } finally {
    fs.chmodSync(root, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a package whose speech script is a link outside it', async () => {
  const { install_script_durable } = await import('./context_files')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-tools-link-')))
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const check = (name: string, setup: (pkg: string, outside: string) => void) => {
    const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
    const pkg = path.join(root, name)
    const tmp = path.join(root, `${name}-tmp`)
    const outside = path.join(root, `${name}-outside.py`)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
    fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    fs.writeFileSync(outside, 'print("outside")\n')
    setup(pkg, outside)
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      'data=',
      `package_check "$pkg"`,
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(
      check('plain', (pkg) => {
        fs.mkdirSync(path.join(pkg, 'tools'))
        fs.writeFileSync(path.join(pkg, 'tools', 'hear.py'), 'print("ok")\n')
      }),
    ).toBe(0)
    expect(
      check('lib-link', (pkg, outside) => {
        fs.mkdirSync(path.join(pkg, 'tools'))
        fs.writeFileSync(path.join(pkg, 'tools', 'hear.py'), 'print("ok")\n')
        fs.symlinkSync(outside, path.join(pkg, 'lib', 'extra.mjs'))
      }),
    ).toBe(1)
    expect(
      check('tools-link', (pkg, outside) => {
        fs.mkdirSync(path.join(pkg, 'tools'))
        fs.symlinkSync(outside, path.join(pkg, 'tools', 'hear.py'))
      }),
    ).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer checks the yink entry it will run', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-entry-run-')))
  const check = (name: string, files: Record<string, string>, dir?: string) => {
    const pkg = path.join(root, name)
    const tmp = path.join(root, `${name}-tmp`)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(
      path.join(pkg, 'package.json'),
      '{"name":"tldraw-sync","version":"9.9.9"}\n',
    )
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    for (const [rel, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(pkg, rel), text)
    }
    if (dir !== undefined) fs.mkdirSync(path.join(pkg, dir))
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      'data=',
      'package_check "$pkg"',
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(check('ok', { 'lib/tldraw-sync.mjs': 'export {}\n' })).toBe(0)
    expect(
      check('escape', {
        'lib/tldraw-sync.mjs': 'export {}\n',
        'lib/yink.mjs': "import '../outside.mjs'\n",
      }),
    ).toBe(1)
    expect(
      check('chain', {
        'lib/tldraw-sync.mjs': "import '../outside.mjs'\n",
        'lib/yink.mjs': "import './tldraw-sync.mjs'\n",
      }),
    ).toBe(1)
    expect(check('dir', { 'lib/tldraw-sync.mjs': 'export {}\n' }, 'lib/yink.mjs')).toBe(0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an older install script is patched to reject a yink entry reaching outside', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const entry_check = `  command_entry="$command_lib/yink.mjs"
  if [ "$command_entry" != "$command_file" ] && [ -f "$command_entry" ]; then
    [ ! -L "$command_entry" ] && [ -s "$command_entry" ] ||
      fail "Missing part of its command."
    command_refs="$command_refs
$(grep -oE '\\.\\.?/[A-Za-z0-9._~@+/-]+\\.mjs' "$command_entry" 2>/dev/null || true)"
  fi
`
  const fresh = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const prior = fresh.replace(entry_check, '')
  const script = install_script_durable(prior)
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-prior-entry-')))
  const check = (files: Record<string, string>) => {
    const pkg = path.join(root, 'pkg')
    const tmp = path.join(root, 'tmp')
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(
      path.join(pkg, 'package.json'),
      '{"name":"tldraw-sync","version":"9.9.9"}\n',
    )
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    for (const [rel, words] of Object.entries(files)) {
      fs.writeFileSync(path.join(pkg, rel), words)
    }
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      'data=',
      'package_check "$pkg"',
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(prior).not.toContain(entry_check)
    expect(check({ 'lib/tldraw-sync.mjs': 'export {}\n' })).toBe(0)
    expect(
      check({
        'lib/tldraw-sync.mjs': 'export {}\n',
        'lib/yink.mjs': "import '../outside.mjs'\n",
      }),
    ).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a command that imports a plain script outside lib', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-command-js-')))
  const check = (name: string, command: string, files: Record<string, string>) => {
    const pkg = path.join(root, name)
    const tmp = path.join(root, `${name}-tmp`)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
    fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), command)
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    for (const [rel, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(pkg, rel), text)
    }
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      'data=',
      'package_check "$pkg"',
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(check('inside', "import './worker.js'\n", { 'lib/worker.js': 'export {}\n' })).toBe(0)
    expect(check('js', "import '../outside.js'\n", { 'outside.js': 'export {}\n' })).toBe(1)
    expect(check('cjs', "import '../outside.cjs'\n", { 'outside.cjs': 'export {}\n' })).toBe(1)
    expect(check('query', "import '../outside.js?v=1'\n", { 'outside.js': 'export {}\n' })).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a package whose manifest link is outside its folder', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-manifest-link-')))
  try {
    const script = install_script_durable(
      fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
    )
    const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
    const start = script.indexOf('  [ -f "$1/package.json" ]')
    const end = script.indexOf('\n  pkg_name=', start)
    const older = install_script_durable(script.slice(0, start) + script.slice(end))
    const older_functions = older.slice(0, older.lastIndexOf('\nmain "$@"'))
    const outside = path.join(root, 'outside.json')
    fs.writeFileSync(outside, '{"name":"yink","version":"9.9.9"}\n')
    const check = (name: string, kind: 'plain' | 'symlink' | 'hard', body = functions) => {
      const pkg = path.join(root, name)
      const tmp = path.join(root, `${name}-tmp`)
      fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
      fs.mkdirSync(tmp, { recursive: true })
      fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
      fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
      const manifest = path.join(pkg, 'package.json')
      if (kind === 'plain') fs.writeFileSync(manifest, '{"name":"yink","version":"9.9.9"}\n')
      else if (kind === 'symlink') fs.symlinkSync(outside, manifest)
      else fs.linkSync(outside, manifest)
      const commands = ['tty=no', `tmp=${JSON.stringify(tmp)}`, `pkg=${JSON.stringify(pkg)}`,
        'data=', 'package_check "$pkg"'].join('\n')
      return Bun.spawnSync(['sh', '-c', `${body}\n${commands}`], {
        env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        timeout: 10_000,
      }).exitCode
    }
    expect(check('plain', 'plain')).toBe(0)
    expect(check('linked', 'symlink')).toBe(1)
    expect(check('second', 'hard')).toBe(1)
    expect(older_functions).toContain('find "$1/package.json" -prune -type f -links 1')
    expect(check('older', 'symlink', older_functions)).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a package whose page file has a second name outside dist', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-page-second-')))
  try {
    const script = install_script_durable(
      fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
    )
    const outside = path.join(root, 'outside.html')
    fs.writeFileSync(outside, '<!doctype html><title>outside</title>\n')
    const make = (name: string, linked: boolean) => {
      const pkg = path.join(root, name)
      const tmp = path.join(root, `${name}-tmp`)
      fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
      fs.mkdirSync(tmp, { recursive: true })
      fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
      fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), '<!doctype html>\n')
      const index = path.join(pkg, 'dist', 'index.html')
      if (linked) fs.linkSync(outside, index)
      else fs.writeFileSync(index, '<!doctype html>\n')
      const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
      const commands = [
        'tty=no',
        `tmp=${JSON.stringify(tmp)}`,
        `pkg=${JSON.stringify(pkg)}`,
        'data=',
        'package_check "$pkg"',
      ].join('\n')
      return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
        env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        timeout: 10_000,
      }).exitCode
    }
    expect(make('plain', false)).toBe(0)
    expect(make('linked', true)).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a nested library import that reaches outside lib', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-nested-lib-')))
  const outside = path.join(root, 'outside.mjs')
  fs.writeFileSync(outside, 'export {}\n')
  const check = (name: string, worker: string, root_file: string | null, link: boolean) => {
    const pkg = path.join(root, name)
    const tmp = path.join(root, `${name}-tmp`)
    fs.mkdirSync(path.join(pkg, 'lib', 'nested'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
    fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), "import './nested/worker.mjs'\n")
    fs.writeFileSync(path.join(pkg, 'lib', 'nested', 'worker.mjs'), worker)
    fs.writeFileSync(path.join(pkg, 'lib', 'nested', 'helper.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    if (root_file !== null) {
      if (link) fs.symlinkSync(outside, path.join(pkg, root_file))
      else fs.writeFileSync(path.join(pkg, root_file), 'export {}\n')
    }
    const commands = ['tty=no', `tmp=${JSON.stringify(tmp)}`, `pkg=${JSON.stringify(pkg)}`,
      'data=', 'package_check "$pkg"'].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(check('inside', "import './helper.mjs'\n", null, false)).toBe(0)
    expect(check('nested-outside', "import '../../outside.js'\n", 'outside.js', false)).toBe(1)
    expect(check('linked-outside', "import '../../outside.mjs'\n", 'outside.mjs', true)).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a nested library require that reaches outside lib', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const fresh = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const old_style = fresh.replace(/  command_big=.*  done <"\$tmp\/command-modules"/s, '')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-nested-require-')))
  const pkg = path.join(root, 'pkg')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-nested-require-tmp-'))
  fs.mkdirSync(path.join(pkg, 'lib', 'nested'), { recursive: true })
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
  fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), "import './nested/worker.cjs'\n")
  fs.writeFileSync(path.join(pkg, 'lib', 'nested', 'worker.cjs'), "require('../../../evil')\n")
  fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
  fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
  const run = (script: string) => {
    const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
    const commands = ['tty=no', `tmp=${JSON.stringify(tmp)}`, `pkg=${JSON.stringify(pkg)}`,
      'data=', 'package_check "$pkg"'].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(run(old_style)).toBe(0)
    expect(run(fresh)).toBe(1)
    expect(run(install_script_durable(old_style))).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('the installer refuses a package whose command runs a tool it does not ship', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-tool-gone-')))
  const tool_call = 'const hear = path.join(root, "tools", "hear.py")\n'
  const escape_call = 'const other = path.join(root, "tools", "../lib/yink.mjs")\n'
  const make = (name: string, call: string, hear: boolean, entry = false) => {
    const pkg = path.join(root, name)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'tools'), { recursive: true })
    const manifest = entry ? 'tldraw-sync' : 'yink'
    fs.writeFileSync(
      path.join(pkg, 'package.json'),
      `{"name":"${manifest}","version":"9.9.9"}\n`,
    )
    fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), entry ? tool_call : call)
    if (entry) fs.writeFileSync(path.join(pkg, 'lib', 'tldraw-sync.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    fs.writeFileSync(path.join(pkg, 'tools', 'auto_send.py'), 'print("ok")\n')
    if (hear) fs.writeFileSync(path.join(pkg, 'tools', 'hear.py'), 'print("ok")\n')
    const tmp = path.join(root, `${name}-tmp`)
    fs.mkdirSync(tmp, { recursive: true })
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      'data=',
      'package_check "$pkg"',
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(make('gone', tool_call, false)).toBe(1)
    expect(make('shipped', tool_call, true)).toBe(0)
    expect(make('entry-gone', tool_call, false, true)).toBe(1)
    expect(make('entry-shipped', tool_call, true, true)).toBe(0)
    expect(make('escape', escape_call, true)).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a package whose compressed page is cut short', async () => {
  const zlib = await import('node:zlib')
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-packed-page-')))
  const plain = 'export const app = "packed-page-words"\n'.repeat(100)
  const check = (name: string, br: 'whole' | 'cut') => {
    const pkg = path.join(root, name)
    const tmp = path.join(root, `${name}-tmp`)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist', 'assets'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
    fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(
      path.join(pkg, 'dist', 'index.html'),
      '<!doctype html><script type="module" src="/assets/app.js"></script>\n',
    )
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), '<!doctype html>\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'assets', 'app.js'), plain)
    const packed = zlib.brotliCompressSync(Buffer.from(plain))
    const bytes = br === 'whole' ? packed : packed.subarray(0, packed.byteLength >> 1)
    fs.writeFileSync(path.join(pkg, 'dist', 'assets', 'app.js.br'), bytes)
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      `runtime=${JSON.stringify(process.execPath)}`,
      'data=',
      'package_check "$pkg"',
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(check('whole', 'whole')).toBe(0)
    expect(check('cut', 'cut')).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the installer refuses a backtick import of a script outside lib', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-tick-command-')))
  const outside = path.join(root, 'outside.mjs')
  fs.writeFileSync(outside, 'export {}\n')
  const check = (name: string, command: string, files: Record<string, string>) => {
    const pkg = path.join(root, name)
    const tmp = path.join(root, `${name}-tmp`)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true })
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"yink","version":"9.9.9"}\n')
    fs.writeFileSync(path.join(pkg, 'lib', 'yink.mjs'), command)
    fs.writeFileSync(path.join(pkg, 'dist', 'index.html'), 'page\n')
    fs.writeFileSync(path.join(pkg, 'dist', 'demo.html'), 'demo\n')
    for (const [rel, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(pkg, rel), text)
    }
    const commands = [
      'tty=no',
      `tmp=${JSON.stringify(tmp)}`,
      `pkg=${JSON.stringify(pkg)}`,
      'data=',
      'package_check "$pkg"',
    ].join('\n')
    return Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    }).exitCode
  }
  try {
    expect(check('inside', 'import(`./worker.mjs`)\n', { 'lib/worker.mjs': 'export {}\n' }))
      .toBe(0)
    expect(check('absolute', 'import(`' + outside + '`)\n', {})).toBe(1)
    expect(check('required', 'require(`' + outside + '`)\n', {})).toBe(1)
    expect(check('file-url', 'import(`' + pathToFileURL(outside).href + '`)\n', {})).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a config write counts as saved when the folder sync fails', async () => {
  const { config_file_write } = await import('./context_files')
  const dir = fs.mkdtempSync('/tmp/config-sync-fail-')
  const target = `${dir}/voice.toml`
  const real = fs.fsyncSync
  let failed = false
  fs.fsyncSync = ((fd: number) => {
    if (!failed && fs.fstatSync(fd).isDirectory()) {
      failed = true
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return real(fd)
  }) as typeof real
  try {
    expect(config_file_write(target, 'hear = "here"\n')).toBe(true)
    expect(fs.readFileSync(target, 'utf8')).toBe('hear = "here"\n')
  } finally {
    fs.fsyncSync = real
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a text write counts as saved when the folder sync fails', () => {
  const dir = fs.mkdtempSync('/tmp/text-write-sync-fail-')
  const target = `${dir}/state.json`
  const real = fs.fsyncSync
  let failed = false
  fs.fsyncSync = ((fd: number) => {
    if (!failed && fs.fstatSync(fd).isDirectory()) {
      failed = true
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return real(fd)
  }) as typeof real
  try {
    expect(() => text_write(target, 'saved words\n')).not.toThrow()
    expect(fs.readFileSync(target, 'utf8')).toBe('saved words\n')
  } finally {
    fs.fsyncSync = real
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a board folder swapped for another folder before it is opened is refused', async () => {
  const { spyOn } = await import('bun:test')
  const os = await import('node:os')
  const path = await import('node:path')
  const { folder_use } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-swap-')))
  const folder = path.join(root, 'Mechanics (0123456789abcdef)')
  const away = path.join(root, 'away')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(folder)
  fs.mkdirSync(outside)
  const real = fs.lstatSync
  let swapped = false
  const swap = spyOn(fs, 'lstatSync').mockImplementation(((...args: unknown[]) => {
    const seen = (real as (...a: unknown[]) => fs.Stats)(...args)
    if (!swapped && args[0] === folder) {
      swapped = true
      fs.renameSync(folder, away)
      fs.renameSync(outside, folder)
    }
    return seen
  }) as typeof fs.lstatSync)
  try {
    expect(() => folder_use([folder], () => 'read')).toThrow()
  } finally {
    swap.mockRestore()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function docker_fake_script(): string {
  return [
    '#!/bin/sh',
    'case "$1" in',
    '  inspect)',
    '    if [ "$2" = -f ]; then name=$4; else name=$2; fi',
    '    [ -f "$DOCKER_STATE/$name" ] || exit 1',
    '    [ "$2" = -f ] || exit 0',
    '    [ "$(cat "$DOCKER_STATE/$name")" = running ] && echo true || echo false ;;',
    '  stop)',
    '    [ "$STOP_FAIL" != yes ] || exit 1',
    '    printf stopped >"$DOCKER_STATE/$2" ;;',
    '  start) printf running >"$DOCKER_STATE/$2" ;;',
    '  run)',
    '    shift; name=""',
    '    while [ $# -gt 0 ]; do',
    '      if [ "$1" = --name ]; then name=$2; shift 2; else shift; fi',
    '    done',
    '    [ "$FAIL_RUN" != yes ] || exit 1',
    '    printf running >"$DOCKER_STATE/$name" ;;',
    '  rm) shift; [ "$1" != -f ] || shift; rm -f "$DOCKER_STATE/$1" ;;',
    '  container)',
    '    shift',
    '    case "$1" in',
    '      rm) shift; [ "$1" != -f ] || shift; rm -f "$DOCKER_STATE/$1" ;;',
    '      rename) mv "$DOCKER_STATE/$2" "$DOCKER_STATE/$3" ;;',
    '      *) exit 1 ;;',
    '    esac ;;',
    '  exec) : ;;',
    '  logs) : ;;',
    '  *) exit 1 ;;',
    'esac',
  ].join('\n')
}

async function docker_update_result(
  started: 'running' | 'stopped' | 'none',
  options: { fail_run?: boolean; fail_port?: boolean; stop_fail?: boolean } = {},
) {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-docker-update-')))
  const bin = path.join(root, 'bin')
  const state = path.join(root, 'state')
  const tmp = path.join(root, 'tmp')
  const home = path.join(root, 'home')
  for (const folder of [bin, state, tmp, home]) fs.mkdirSync(folder)
  if (started !== 'none') fs.writeFileSync(path.join(state, 'c'), started)
  fs.writeFileSync(path.join(state, 'c.previous'), 'unrelated')
  fs.mkdirSync(path.join(tmp, 'code', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'code', 'lib', 'yink.mjs'), '')
  const docker = docker_fake_script()
  fs.writeFileSync(path.join(bin, 'docker'), docker, { mode: 0o755 })
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  const commands = [
    'tty=no',
    'download() { :; }',
    'image_build() { :; }',
    'native_retire() { :; }',
    options.fail_port ? 'port_choose() { fail "Port refused"; }' : 'port_choose() { :; }',
    'settings_write() { :; }',
    'board_up() { return 0; }',
    'command_place() { :; }',
    'signin_check() { :; }',
    'speech_wait() { :; }',
    'path_note() { :; }',
    'container=c',
    'image=yink:latest',
    `home=${JSON.stringify(home)}`,
    `data=${JSON.stringify(path.join(home, 'data'))}`,
    `settings_file=${JSON.stringify(path.join(home, 'settings.json'))}`,
    `tmp=${JSON.stringify(tmp)}`,
    `rows=${JSON.stringify(path.join(tmp, 'rows'))}`,
    'voice=openai',
    "install_flags=''",
    "restore=no discard_stage=no stage='' target_version=''",
    'trap install_finish EXIT',
    'install_docker',
  ].join('\n')
  try {
    const ran = Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: {
        HOME: root,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        DOCKER_STATE: state,
        FAIL_RUN: options.fail_run ? 'yes' : 'no',
        STOP_FAIL: options.stop_fail ? 'yes' : 'no',
      },
      timeout: 20_000,
    })
    const state_files: Record<string, string> = {}
    for (const name of fs.readdirSync(state)) {
      state_files[name] = fs.readFileSync(path.join(state, name), 'utf8')
    }
    return { code: ran.exitCode, state: state_files, stderr: ran.stderr.toString() }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('a failed Docker update restores only the board it replaced', async () => {
  const failed = await docker_update_result('running', { fail_run: true })
  expect(failed.code, failed.stderr).not.toBe(0)
  expect(failed.state).toEqual({ c: 'running', 'c.previous': 'unrelated' })
  const early = await docker_update_result('running', { fail_port: true })
  expect(early.code, early.stderr).not.toBe(0)
  expect(early.state).toEqual({ c: 'running', 'c.previous': 'unrelated' })
  const stopped = await docker_update_result('stopped', { fail_run: true })
  expect(stopped.code, stopped.stderr).not.toBe(0)
  expect(stopped.state).toEqual({ c: 'stopped', 'c.previous': 'unrelated' })
  const refused = await docker_update_result('running', { stop_fail: true })
  expect(refused.code, refused.stderr).not.toBe(0)
  expect(refused.state).toEqual({ c: 'running', 'c.previous': 'unrelated' })
  const fresh = await docker_update_result('none')
  expect(fresh.code, fresh.stderr).toBe(0)
  expect(fresh.state).toEqual({ c: 'running', 'c.previous': 'unrelated' })
})

test('writing a setting sweeps only its expired working copies', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { config_file_write } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setting-sweep-')))
  try {
    const file = path.join(root, 'voice.toml')
    const stale = `${file}.0123456789abcdef.tmp`
    const fresh = `${file}.fedcba9876543210.tmp`
    const other = path.join(root, 'agents.toml.0123456789abcdef.tmp')
    fs.writeFileSync(stale, 'old')
    fs.writeFileSync(fresh, 'new')
    fs.writeFileSync(other, 'other')
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    fs.utimesSync(stale, old, old)
    fs.utimesSync(other, old, old)
    expect(config_file_write(file, 'hear = "here"\n')).toBe(true)
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function docker_to_native_commands(home: string, tmp: string): string[] {
  return [
    'tty=no',
    'cursor_show() { :; }',
    'board_stop() { :; }',
    'container=c',
    `home=${JSON.stringify(home)}`,
    `data=${JSON.stringify(require('node:path').join(home, 'data'))}`,
    `settings_file=${JSON.stringify(require('node:path').join(home, 'settings.json'))}`,
    `tmp=${JSON.stringify(tmp)}`,
    'os=linux',
    'restore=no',
    'target_version=',
    'discard_stage=no',
    "stage=''",
    'trap install_finish EXIT',
    'docker_retire',
    'fail "The new board did not start."',
  ]
}

async function docker_to_native(started: 'running' | 'stopped') {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-native-switch-'))
  const bin = path.join(root, 'bin')
  const state = path.join(root, 'state')
  const tmp = path.join(root, 'tmp')
  const home = path.join(root, 'home')
  for (const folder of [bin, state, tmp, home]) fs.mkdirSync(folder)
  fs.writeFileSync(path.join(state, 'c'), started)
  fs.writeFileSync(
    path.join(bin, 'docker'),
    [
      '#!/bin/sh',
      `state=${JSON.stringify(state)}`,
      'case "$1" in',
      '  inspect)',
      '    [ -f "$state/c" ] || exit 1',
      '    if [ "$2" = -f ]; then',
      '      [ "$(cat "$state/c")" = running ] && echo true || echo false',
      '      exit 0',
      '    fi',
      '    exit 0 ;;',
      '  stop) printf stopped >"$state/c" ;;',
      '  start) printf running >"$state/c" ;;',
      '  rm) shift; [ "$1" != -f ] || shift; rm -f "$state/$1" ;;',
      '  container)',
      '    shift; [ "$1" = rm ] || exit 1; shift',
      '    [ "$1" != -f ] || shift; rm -f "$state/$1" ;;',
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'),
    { mode: 0o755 },
  )
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const commands = docker_to_native_commands(home, tmp).join('\n')
  const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
  try {
    const ran = Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: { HOME: root, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
      timeout: 10_000,
    })
    const file = path.join(state, 'c')
    return {
      code: ran.exitCode,
      state: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null,
      stderr: ran.stderr.toString(),
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('a failed Docker to native switch restores the running container', async () => {
  const ran = await docker_to_native('running')
  expect(ran.code).not.toBe(0)
  expect(ran.state).toBe('running')
})

test('a failed Docker to native switch keeps an already stopped container stopped', async () => {
  const ran = await docker_to_native('stopped')
  expect(ran.code).not.toBe(0)
  expect(ran.state).toBe('stopped')
})



async function installer_records_lines(): Promise<string[]> {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const call = '\nmain \"$@\"'
  expect(script.trimEnd().endsWith(call)).toBe(true)
  const functions = script.slice(0, script.lastIndexOf(call))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-records-sync-')))
  const stubs = path.join(root, 'stubs')
  const log = path.join(root, 'calls.log')
  const mv = Bun.which('mv')
  const cp = Bun.which('cp')
  expect([mv, cp]).toEqual([mv, cp])
  const stub = (name: string, body: string) => {
    fs.writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  fs.mkdirSync(stubs)
  try {
    stub('node', 'for last; do :; done\necho "sync $last" >> "$LOG"')
    stub('sync', 'echo "sync $*" >> "$LOG"')
    stub('mv', `echo "mv $*" >> "$LOG"\nexec '${mv}' "$@"`)
    stub('cp', `echo "cp $*" >> "$LOG"\nexec '${cp}' "$@"`)
    stub('systemctl', 'echo "systemctl $*" >> "$LOG"')
    stub('loginctl', 'echo "loginctl $*" >> "$LOG"')
    const home = path.join(root, 'home')
    const agent = path.join(home, 'config', 'tldraw-sync.service')
    const tmp = path.join(root, 'tmp')
    fs.mkdirSync(path.dirname(agent), { recursive: true })
    fs.mkdirSync(tmp)
    fs.writeFileSync(path.join(tmp, 'service'), '[Unit]\n')
    const commands = `
bin=$HOME/bin
unit=tldraw-sync.service
agent=${JSON.stringify(agent)}
os=linux
home=${JSON.stringify(home)}
data=${JSON.stringify(path.join(root, 'data'))}
settings_file=${JSON.stringify(path.join(home, 'settings.json'))}
runtime=$HOME/stubs/node
entry=$home/lib/yink.mjs
board_path=/usr/bin
tmp=${JSON.stringify(tmp)}
domain=gui/501
command_write "echo hi"
board_systemd
cursor_show() { :; }
board_stop() { :; }
board_up() { :; }
restore=yes
target_version=
discard_stage=no
old_link=
stage=
install_finish
`
    const ran = Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      cwd: root,
      env: { HOME: root, PATH: `${stubs}:/usr/bin:/bin`, LOG: log },
      timeout: 10_000,
    })
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('the installer syncs each record it replaces around the move', async () => {
  const lines = await installer_records_lines()
  const agent_move = lines.findIndex(
    (line) => line.startsWith('mv ') && line.includes('.service.partial'),
  )
  expect(agent_move).toBeGreaterThanOrEqual(0)
  const command_moves = lines
    .map((line, index) => (line.startsWith('mv ') ? index : -1))
    .filter((index) => index >= 0 && index < agent_move)
  expect(command_moves.length).toBe(2)
  const syncs = (from: number, to: number) =>
    lines.slice(from, to).filter((line) => line.startsWith('sync')).length
  for (const at of command_moves) {
    expect(syncs(0, at)).toBeGreaterThan(0)
    expect(syncs(at + 1, lines.length)).toBeGreaterThan(0)
  }
  expect(syncs(0, agent_move)).toBeGreaterThan(0)
  expect(syncs(agent_move + 1, lines.length)).toBeGreaterThan(0)
  const restore_copy = lines.findIndex(
    (line) => line.startsWith('cp ') && line.endsWith('.service.restore'),
  )
  expect(restore_copy).toBeGreaterThanOrEqual(0)
  const restore_move = lines.findIndex(
    (line, index) => index > restore_copy && line.startsWith('mv ') && line.includes('.service'),
  )
  expect(restore_move).toBeGreaterThan(restore_copy)
  expect(syncs(restore_copy, restore_move)).toBeGreaterThan(0)
  expect(syncs(restore_move + 1, lines.length)).toBeGreaterThan(0)
})

test('a text write does not wait forever when its temporary becomes a pipe', () => {
  const now_ms = 1_000_000
  const folder = '/home/person/boards/Mechanics'
  const target = `${folder}/brief.md`
  const temporary = `${target}.${process.pid}.tmp`
  const files = new Files(() => now_ms, 501)
  const waited: string[] = []
  const caller: Caller = {
    uid: 501,
    gone: false,
    umask: 0o022,
    cwd: '/',
    check: () => {},
    changing: () => {},
    changed: () => {},
    output: () => {},
    waits_for_ever: (file) => void waited.push(file),
  }
  const owner = { gone: false, enter: (run: () => void) => run() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const sim = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  files.make_folder(folder, 0o700, 501)
  files.make_file(target, 'the board before\n', 0o600, 501)
  let planted = false
  files.on_look = (what, seen, name) => {
    if (planted || what !== 'open' || name !== temporary.split('/').pop()) return
    planted = true
    files.entry_remove(seen, name)
    const pipe = files.node_new('file', 0o600, 501)
    pipe.pipe = true
    files.entry_set(seen, name, pipe)
  }
  const held = new Map<string, unknown>()
  const real_constants = fs.constants
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  fs.constants = sim.constants as typeof fs.constants
  try {
    try {
      text_write(target, 'the board now\n')
    } catch {}
    const node = files.find(target, 501, 'lstat', false).node
    expect(planted).toBe(true)
    expect(waited).toEqual([])
    expect(node?.kind).toBe('file')
    expect(node?.pipe).toBe(false)
    expect(['the board before\n', 'the board now\n']).toContain(files.text(target) ?? '')
  } finally {
    files.on_look = null
    fs.constants = real_constants
    for (const [name, call] of held) real[name] = call
  }
})

test('the installer settings write sweeps dead working copies', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { install_script_durable } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-install-sweep-')))
  try {
    const home = path.join(root, 'home')
    const settings = path.join(home, 'settings.json')
    const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
    const stale = `${settings}.${dead}.partial`
    const live = `${settings}.${process.pid}.partial`
    const foreign = path.join(home, `other.json.${dead}.partial`)
    const other = path.join(home, 'settings.json.bak')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(settings, JSON.stringify({ YINK_VOICE_KEY: 'sk-old' }), { mode: 0o600 })
    fs.writeFileSync(stale, JSON.stringify({ YINK_VOICE_KEY: 'sk-old' }), { mode: 0o600 })
    fs.writeFileSync(live, 'live\n', { mode: 0o600 })
    fs.writeFileSync(foreign, 'foreign\n', { mode: 0o600 })
    fs.writeFileSync(other, 'backup\n', { mode: 0o600 })
    const script = install_script_durable(
      fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
    )
    const functions = script.slice(0, script.lastIndexOf('\nmain "$@"'))
    const commands = [
      'settings_file=$SETTINGS_FILE',
      'data=$SETTINGS_DATA',
      'port=8444',
      'voice_key=',
      'settings_write',
    ].join('\n')
    const ran = Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
      env: {
        HOME: home,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        SETTINGS_FILE: settings,
        SETTINGS_DATA: path.join(home, 'data'),
      },
      timeout: 10_000,
    })
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toMatchObject({ YINK_PORT: '8444' })
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(foreign)).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
    expect(fs.existsSync(stale)).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('fsyncing a folder does not hang on a pipe at its path', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'context-pipe-folder-')))
  const pipe = path.join(root, 'native')
  try {
    const made = Bun.spawnSync(['mkfifo', pipe])
    expect(made.exitCode).toBe(0)
    const module = path.join(import.meta.dir, 'context_files.ts')
    const code = `import { folder_forced } from ${JSON.stringify(module)}\n` +
      `folder_forced(${JSON.stringify(pipe)})`
    const child = Bun.spawn([process.execPath, '-e', code], {
      stdout: 'ignore', stderr: 'ignore',
    })
    const hung = await Promise.race([
      child.exited.then(() => false),
      Bun.sleep(4000).then(() => true),
    ])
    if (hung) {
      child.kill()
      await child.exited
    }
    expect(hung).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('sweeping removes dead fallback working copies and keeps live ones', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { temps_swept } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'temps-fallback-')))
  const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
  const keeper = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
  })
  try {
    const orphan = path.join(root, `.yink-${dead}.partial`)
    const live = path.join(root, `.yink-${keeper.pid}.partial`)
    const other = path.join(root, 'notes.txt')
    fs.writeFileSync(orphan, 'stale\n', { mode: 0o600 })
    fs.writeFileSync(live, 'live\n', { mode: 0o600 })
    fs.writeFileSync(other, 'mine\n', { mode: 0o600 })
    temps_swept(root, (base) => base === 'drawing.png')
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
  } finally {
    keeper.kill()
    await keeper.exited
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a new file write sweeps dead fallback working copies and keeps live ones', async () => {
  const os = await import('node:os')
  const path = await import('node:path')
  const { file_new_write } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'file-new-sweep-')))
  const dead = Bun.spawnSync([process.execPath, '-e', '']).pid
  const keeper = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
  })
  try {
    const out = path.join(root, 'voice.webm')
    const orphan = path.join(root, `.yink-${dead}.partial`)
    const live = path.join(root, `.yink-${keeper.pid}.partial`)
    const other = path.join(root, 'notes.txt')
    fs.writeFileSync(orphan, 'stale working copy', { mode: 0o600 })
    fs.writeFileSync(live, 'live\n', { mode: 0o600 })
    fs.writeFileSync(other, 'mine\n', { mode: 0o600 })
    const sound = new TextEncoder().encode('recorded sound')
    expect(file_new_write(out, sound)).toBe(true)
    expect(fs.readFileSync(out).equals(Buffer.from(sound))).toBe(true)
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
  } finally {
    keeper.kill()
    await keeper.exited
    fs.rmSync(root, { recursive: true, force: true })
  }
})
