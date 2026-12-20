// The one-line install, site/install, writes over its folder. It must refuse a folder that is not
// its own before it downloads or changes anything.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { settings_file_name, settings_read, yink_env } from '../runtime/yink_env'

const script = path.resolve(import.meta.dir, '../../site/install')

function install_run(home: string, folder: string) {
  return Bun.spawnSync(['sh', script], {
    env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TLDRAW_SYNC_HOME: folder },
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

test('the install script parses as POSIX sh', () => {
  expect(Bun.spawnSync(['sh', '-n', script]).exitCode).toBe(0)
})

test.skipIf(!['darwin', 'linux'].includes(process.platform))(
  'the install refuses a folder that holds something else, or a git checkout, and changes nothing',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-install-'))

    try {
      const home = path.join(root, 'home')
      fs.mkdirSync(home)
      const foreign = path.join(root, 'foreign')
      fs.mkdirSync(foreign)
      fs.writeFileSync(path.join(foreign, 'notes.txt'), 'mine')
      const checkout = path.join(root, 'checkout')
      fs.mkdirSync(path.join(checkout, '.git'), { recursive: true })
      fs.writeFileSync(path.join(checkout, 'package.json'), '{ "name": "tldraw-sync" }')

      const refused = install_run(home, foreign)
      expect(refused.exitCode).toBe(1)
      expect(refused.stderr.toString()).toContain('holds something else')
      expect(fs.readdirSync(foreign)).toEqual(['notes.txt'])
      expect(fs.readFileSync(path.join(foreign, 'notes.txt'), 'utf8')).toBe('mine')

      fs.mkdirSync(path.join(foreign, 'data'))
      fs.writeFileSync(path.join(foreign, 'package.json'), '{ "name": "yink" }')
      expect(install_run(home, foreign).stderr.toString()).toContain('holds something else')
      expect(fs.readFileSync(path.join(foreign, 'notes.txt'), 'utf8')).toBe('mine')

      const pulled = install_run(home, checkout)
      expect(pulled.exitCode).toBe(1)
      expect(pulled.stderr.toString()).toContain('git checkout')
      expect(fs.readdirSync(checkout).sort()).toEqual(['.git', 'package.json'])

      // Refused before Bun was fetched or a LaunchAgent written.
      expect(fs.readdirSync(home)).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

// The one-line install asks its questions itself, before anything runs; `tldraw-sync install`
// asks the same when run by hand. They must offer the same choices in the same words.
test('the install script asks as yink install does', async () => {
  const { permissions_question } = await import('./install_permissions')
  const { voice_question } = await import('./install_voice')
  const text = fs.readFileSync(script, 'utf8')

  for (const line of [...permissions_question.split('\n'), ...voice_question.split('\n')]) {
    expect(text).toContain(line.trim())
  }
})

// Run the installer's own functions, keeping the network, speech and service managers out.
function run_fixture(root: string, commands: string, variables: Record<string, string> = {}) {
  const text = fs.readFileSync(script, 'utf8')
  const call = '\nmain "$@"'
  expect(text.trimEnd().endsWith(call)).toBe(true)
  const functions = text.slice(0, text.lastIndexOf(call))
  return Bun.spawnSync(['sh', '-c', functions + '\n' + commands], {
    cwd: root,
    env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...variables },
    timeout: 10_000,
  })
}

test('only a missing default archive while 1.0.0 is latest can use the original asset', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-download-'))
  try {
    const commands = `
      tmp=$HOME
      curl() {
        case "$*" in
          *github.com/bout3fiddy/yink/releases/latest/download/yink.tar.gz*)
            echo "$status_code"; return 22 ;;
          *api.github.com/repositories/1470456463/releases/latest*)
            printf '{"tag_name":"%s"}' "$tag" > "$tmp/latest.json" ;;
          *api.github.com/repositories/1470456463/releases/assets/868151645*) echo original ;;
          *) return 22 ;;
        esac
      }
      archive_get
    `
    const missing = { status_code: '404', tag: 'v1.0.0' }
    const original = run_fixture(root, commands, missing)
    expect(original.exitCode).toBe(0)
    expect(original.stdout.toString().trim()).toBe('original')
    const overrides: Record<string, string>[] = [
      { status_code: '500' },
      { tag: 'v1.0.1' },
      { YINK_ARCHIVE: 'file:///missing' },
      { TLDRAW_SYNC_ARCHIVE: 'file:///missing' },
    ]
    for (const change of overrides) {
      const result = run_fixture(root, commands, { ...missing, ...change })
      expect(result.exitCode).not.toBe(0)
      expect(result.stdout.toString()).not.toContain('original')
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// Another update may switch `current` while this one runs: the release it names stays (#142).
test('pruning keeps the release current names, though another update put it there', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-prune-'))
  try {
    const result = run_fixture(root, `
      home=$HOME data=$HOME/data package_files='' previous_release=''
      mkdir -p releases/1.0.0.old releases/2.0.0.mine releases/2.0.0.other data
      ln -s releases/2.0.0.other current
      stage=$home/releases/2.0.0.mine
      releases_prune && ls releases
    `)
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    expect(result.stdout.toString()).toBe('2.0.0.mine\n2.0.0.other\n')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// Nor is the stage of an update still placing it taken; one whose update has ended (even if
// its PID was reused) is (#165, #172).
test('pruning keeps the stage of an update still running', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-prune-'))
  try {
    const result = run_fixture(root, `
      home=$HOME data=$HOME/data package_files='' previous_release=''
      mkdir -p releases/2.0.0.mine releases/2.0.0.placing releases/2.0.0.ended \
        releases/1.0.0.reused releases/1.0.0.legacy data
      ln -s releases/2.0.0.mine current
      stage=$home/releases/2.0.0.mine
      printf '%s %s\\n' "$$" "$(process_started "$$")" > releases/2.0.0.placing/.staging
      sh -c 'exit 0' & ended=$!; wait "$ended"
      printf '%s %s\\n' "$ended" "Mon Jan 1 00:00:00 2020" > releases/2.0.0.ended/.staging
      sleep 10 & reused=$!
      printf '%s %s\\n' "$reused" "Mon Jan 1 00:00:00 2020" > releases/1.0.0.reused/.staging
      printf '%s\\n' "$reused" > releases/1.0.0.legacy/.staging
      releases_prune
      kill "$reused" 2>/dev/null || true
      wait "$reused" 2>/dev/null || true
      ls releases
    `)
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    expect(result.stdout.toString()).toBe('2.0.0.mine\n2.0.0.placing\n')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// A release from each side of the name change. The old one has only its original CLI.
function archive_make(root: string, name: string) {
  const folder = path.join(root, name)
  const file = path.join(root, name + '.tar.gz')
  const version = name === 'yink' ? '1.0.1' : '1.0.0'
  fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(folder, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name, version }, null, 2))
  fs.writeFileSync(path.join(folder, 'dist', 'index.html'), `<!doctype html><title>${name}</title>`)
  fs.writeFileSync(path.join(folder, 'lib', name + '.mjs'), name)
  if (name === 'yink') fs.symlinkSync('yink.mjs', path.join(folder, 'lib', 'tldraw-sync.mjs'))
  expect(Bun.spawnSync(['tar', '-czf', file, '-C', root, name]).exitCode).toBe(0)
  return 'file://' + file
}

// Rollback Fetch: a release that is not kept is downloaded under the name all releases have.
test('a return to 1.0.0, not kept, downloads the archive it published', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-return-'))
  try {
    const file = archive_make(root, 'tldraw-sync').slice('file://'.length)
    const result = run_fixture(root, `
      home=$HOME tmp=$HOME/tmp target_version=1.0.0 archive='' row=1
      mkdir "$tmp"
      row_put() { :; }
      curl() {
        case "$*" in
          *releases/download/v1.0.0/tldraw-sync.tar.gz*) cp "$file" "$tmp/code.tar.gz" ;;
          *) return 22 ;;
        esac
      }
      download && cat "$tmp/version"
    `, { file })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    expect(result.stdout.toString()).toBe('1.0.0')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the first Yink upgrade keeps data, the service and both commands', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-upgrade-'))
  try {
    const home = path.join(root, 'installed board')
    const data = path.join(home, 'data')
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'saved'), 'original')
    const old = archive_make(root, 'tldraw-sync')
    const current = archive_make(root, 'yink')
    const commands = `
      uname() { echo Darwin; }
      terminal() { return 1; }
      docker_retire() { :; }
      board_stop() { :; }
      port_used() { return 1; }
      signin_check() { :; }
      runtime_get() { printf '%s' "$HOME/runtime" > "$tmp/runtime"; }
      board_keep() {
        [ "$label" = com.tldraw-sync.board ] || fail "changed service"
        [ "$port" = "$expected_port" ] || fail "wrong port"
      }
      main
      "$bin/yink" test
      "$bin/tldraw-sync" test
    `
    const runtime = '#!/bin/sh\n[ "$2" != test ] || echo "$(cat "$1")"\n'
    fs.writeFileSync(path.join(root, 'runtime'), runtime, { mode: 0o700 })
    const previous = { TLDRAW_SYNC_HOME: home, TLDRAW_SYNC_ARCHIVE: old, TLDRAW_SYNC_PORT: '8888' }
    const install = run_fixture(root, commands, { ...previous, expected_port: '8888' })
    expect(install.exitCode, install.stderr.toString()).toBe(0)
    expect(install.stdout.toString()).toEndWith('tldraw-sync\ntldraw-sync\n')
    const upgrade = run_fixture(root, commands, {
      ...previous,
      TLDRAW_SYNC_HOME: path.join(root, 'unused'),
      YINK_HOME: home,
      YINK_ARCHIVE: current,
      YINK_PORT: '8989',
      expected_port: '8989',
    })
    expect(upgrade.exitCode, upgrade.stderr.toString()).toBe(0)
    expect(upgrade.stdout.toString()).toEndWith('yink\nyink\n')
    expect(fs.readFileSync(path.join(data, 'saved'), 'utf8')).toBe('original')
    expect(fs.readFileSync(path.join(home, 'lib', 'tldraw-sync.mjs'), 'utf8')).toBe('yink')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 20_000)

test('the installer checks Node for SQLite before replacing a board', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-runtime-'))
  try {
    const commands = `
      tmp=$HOME
      rows=$tmp/rows
      row_add 'runtime'
      node() {
        case "$*" in
          *node:sqlite*DatabaseSync*:memory:*) [ "$sqlite" = yes ] ;;
          *process.versions.node*) echo "$node_version" ;;
          *) return 1 ;;
        esac
      }
      bun_get() { printf '%s' bun >"$tmp/runtime"; }
      runtime_get
      cat "$tmp/runtime"
    `
    const probe = (node_version: string, sqlite: string, wanted = '') =>
      run_fixture(root, commands, { node_version, sqlite, YINK_RUNTIME: wanted })
    expect(probe('22.12.0', 'no').stdout.toString()).toBe('bun')
    expect(probe('22.13.0', 'yes').stdout.toString()).toBe('node')
    expect(probe('22.13.0', 'no').stdout.toString()).toBe('bun')
    expect(probe('21.0.0', 'yes').stdout.toString()).toBe('bun')
    expect(probe('23.0.0', 'yes', 'bun').stdout.toString()).toBe('bun')
    const explicit = probe('22.12.0', 'no', 'node')
    expect(explicit.exitCode).toBe(1)
    expect(explicit.stderr.toString()).toContain('SQLite')
    expect(probe('22.13.0', 'yes', 'node').stdout.toString()).toBe('node')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the container checks the same SQLite API before installing agents', () => {
  const dockerfile = fs.readFileSync(path.resolve(import.meta.dir, '../../Dockerfile'), 'utf8')
  const check = dockerfile.split('\n').find(line => line.startsWith('RUN node -e '))
  expect(check).toBeDefined()
  expect(check).toContain('node:sqlite')
  expect(check).toContain('DatabaseSync')
  expect(check).toContain(':memory:')
  expect(fs.readFileSync(script, 'utf8')).toContain(check!.slice('RUN node -e '.length))
  expect(dockerfile.indexOf(check!)).toBeLessThan(dockerfile.indexOf('RUN npm install'))
})

test('the installer distinguishes a required failure from a speech warning', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-rows-'))
  try {
    const commands = `
      rows=$HOME/rows
      job 'Speech' false
      speech=$row
      if [ "$kind" = required ]; then rows_wait; else speech_wait; fi
      echo kept
    `
    const required = run_fixture(root, commands, { kind: 'required' })
    expect(required.exitCode).toBe(1)
    expect(required.stderr.toString()).toContain('Speech did not finish')
    const optional = run_fixture(root, commands, { kind: 'optional' })
    expect(optional.exitCode).toBe(0)
    expect(optional.stdout.toString()).toContain('voice fetches them')
    expect(optional.stdout.toString()).toContain('kept')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('port_choose migrates --port from an older service file before settings.json exists', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-port-migrate-'))
  try {
    const unit = path.join(root, 'tldraw-sync.service')
    const exec = 'ExecStart="/usr/bin/node" "/x/lib/yink.mjs" serve --port 8412'
    fs.writeFileSync(unit, `[Service]\n${exec}\n`)
    const commands = `
      os=linux
      install_target=native
      agent=$HOME/tldraw-sync.service
      settings_file=$HOME/settings.json
      port_used() { return 1; }
      port_choose
      echo "$port"
    `
    const res = run_fixture(root, commands)
    expect(res.exitCode, res.stderr.toString()).toBe(0)
    expect(res.stdout.toString().trim()).toBe('8412')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// The service reads the port and the boards' folder from settings.json, so it is told where
// that file is: one kept outside the install folder would be missed at login.
test('the service is told where its settings are kept, under systemd and launchd', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-service-settings-'))
  try {
    const commands = `
      agent=$HOME/service
      unit=tldraw-sync.service
      label=app.yink.board
      domain=gui/0
      runtime=/usr/bin/node
      entry=$HOME/current/lib/yink.mjs
      home=$HOME/installed
      port=8989
      board_path=/usr/bin
      settings_file="$HOME/private & kept/settings.json"
      systemctl() { return 0; }
      loginctl() { :; }
      launchctl() { return 0; }
      plutil() { return 0; }
      board_systemd && cat "$agent" && board_launchd && cat "$agent"
    `
    const res = run_fixture(root, commands)
    expect(res.exitCode, res.stderr.toString()).toBe(0)
    const text = res.stdout.toString()
    const kept = path.join(root, 'private & kept/settings.json')
    expect(text).toContain(`Environment="YINK_SETTINGS=${kept}"`)
    const escaped = kept.replace('&', '&amp;')
    expect(text).toContain(`<key>YINK_SETTINGS</key><string>${escaped}</string>`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('systemd and launchd preserve quotes, backslashes and entities in a settings path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-settings-escape-'))
  try {
    const kept = path.join(root, 'private "quoted" \\" \\ & <kept> %n/settings.json')
    const commands = `
      unit=tldraw-sync.service
      label=app.yink.board
      domain=gui/0
      runtime=/usr/bin/node
      entry=$HOME/current/lib/yink.mjs
      home=$HOME/installed
      port=8989
      board_path=/usr/bin
      systemctl() { return 0; }
      loginctl() { :; }
      launchctl() { return 0; }
      plutil() { return 0; }
      agent=$HOME/tldraw-sync.service
      board_systemd
      agent=$HOME/app.yink.board.plist
      board_launchd
    `
    const res = run_fixture(root, commands, { settings_file: kept })
    expect(res.exitCode, res.stderr.toString()).toBe(0)

    const unit = fs.readFileSync(path.join(root, 'tldraw-sync.service'), 'utf8')
    const unit_escaped = kept
      .replaceAll('\\', '\\\\')
      .replaceAll('"', '\\"')
      .replaceAll('%', '%%')
    expect(unit).toContain(`Environment="YINK_SETTINGS=${unit_escaped}"`)

    const plist_path = path.join(root, 'app.yink.board.plist')
    const plist = fs.readFileSync(plist_path, 'utf8')
    const xml_escaped = kept
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
    expect(plist).toContain(`<key>YINK_SETTINGS</key><string>${xml_escaped}</string>`)
    const plutil = Bun.which('plutil')
    if (plutil) {
      const lint = Bun.spawnSync([plutil, '-lint', '-s', plist_path])
      expect(lint.exitCode, lint.stderr.toString()).toBe(0)
      const parsed = Bun.spawnSync([
        plutil, '-extract', 'EnvironmentVariables.YINK_SETTINGS', 'raw', '-o', '-', plist_path,
      ])
      expect(parsed.exitCode, parsed.stderr.toString()).toBe(0)
      expect(parsed.stdout.toString().replace(/\n$/, '')).toBe(kept)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a relative settings path is passed as absolute to systemd, launchd and Docker', () => {
  // The installer resolves against $PWD, which on macOS is /private/var for a /var temp folder.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-relative-settings-')))
  try {
    fs.mkdirSync(path.join(root, 'kept'))
    const kept = path.join(root, 'kept', settings_file_name)
    const commands = `
      unit=tldraw-sync.service
      label=app.yink.board
      domain=gui/0
      runtime=/usr/bin/node
      entry=$HOME/current/lib/yink.mjs
      home=$HOME/installed
      data=$HOME/installed/data
      container=yink-board
      image=yink-board:latest
      row=1
      board_path=/usr/bin
      systemctl() { return 0; }
      loginctl() { :; }
      launchctl() { return 0; }
      plutil() { return 0; }
      board_up() { return 0; }
      row_put() { :; }
      docker() { [ "$1" = run ] && printf '%s\n' "$*" >"$HOME/docker.args"; return 0; }
      settings_file=kept/${settings_file_name}
      agent=$HOME/tldraw-sync.service
      board_systemd
      settings_file=kept/${settings_file_name}
      agent=$HOME/app.yink.board.plist
      board_launchd
      settings_file=kept/${settings_file_name}
      container_run
    `
    const res = run_fixture(root, commands)
    expect(res.exitCode, res.stderr.toString()).toBe(0)
    expect(fs.readFileSync(path.join(root, 'tldraw-sync.service'), 'utf8')).toContain(
      `Environment="YINK_SETTINGS=${kept}"`,
    )
    expect(fs.readFileSync(path.join(root, 'app.yink.board.plist'), 'utf8')).toContain(
      `<key>YINK_SETTINGS</key><string>${kept}</string>`,
    )
    expect(fs.readFileSync(path.join(root, 'docker.args'), 'utf8')).toContain(
      `YINK_SETTINGS=${kept}`,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('1.13.0 starts at login on the chosen port and data folder without reading settings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-back-'))
  try {
    const run = run_fixture(root, `
      home=$HOME
      entry=$home/current/lib/yink.mjs
      data="$home/boards & maps %n"
      settings_file=$home/settings.json
      runtime=/usr/bin/node
      board_path=/usr/bin
      port=49197
      legacy=yes
      domain=gui/0
      systemctl() { :; }
      loginctl() { :; }
      launchctl() { :; }
      plutil() { :; }
      agent=$home/service
      board_systemd
      agent=$home/agent
      board_launchd
    `)
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    const unit = fs.readFileSync(path.join(root, 'service'), 'utf8')
    expect(unit).toContain('serve --port 49197')
    expect(unit).toContain(`Environment="BOARD_DATA_DIR=${root}/boards & maps %%n"`)
    const plist = fs.readFileSync(path.join(root, 'agent'), 'utf8')
    expect(plist).toMatch(/<string>--port<\/string>\s*<string>49197<\/string>/)
    const escaped = `${root}/boards &amp; maps %n`
    expect(plist).toContain(`<key>BOARD_DATA_DIR</key><string>${escaped}</string>`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('settings_write drops conflicting saved aliases and keeps YINK_* ahead of legacy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-alias-'))
  try {
    const file = path.join(root, settings_file_name)
    const write = (env: Record<string, string>, extra = '') =>
      run_fixture(root, `
        settings_file=$HOME/${settings_file_name}
        data=$HOME/data
        port=8444
        voice_key=''
        ${extra}
        settings_write
      `, env)

    // Legacy override removes a conflicting saved YINK_* alias.
    fs.writeFileSync(file, JSON.stringify({ YINK_WAY_IN: '1', TLDRAW_SYNC_PORT: '9000' }))
    expect(write({ TLDRAW_SYNC_WAY_IN: '0' }).exitCode).toBe(0)
    expect(settings_read(file)).not.toHaveProperty('YINK_WAY_IN')
    expect(settings_read(file)).not.toHaveProperty('TLDRAW_SYNC_PORT')
    const after_legacy: NodeJS.ProcessEnv = { YINK_SETTINGS: file }
    yink_env(after_legacy, root)
    expect(after_legacy.TLDRAW_SYNC_WAY_IN).toBe('0')
    expect(after_legacy.YINK_PORT).toBe('8444')

    // Canonical override removes a conflicting saved TLDRAW_SYNC_* alias.
    expect(write({ YINK_WAY_IN: '1' }).exitCode).toBe(0)
    expect(settings_read(file)).not.toHaveProperty('TLDRAW_SYNC_WAY_IN')
    const after_canonical: NodeJS.ProcessEnv = { YINK_SETTINGS: file }
    yink_env(after_canonical, root)
    expect(after_canonical.TLDRAW_SYNC_WAY_IN).toBe('1')

    // When both spellings are provided together, YINK_* wins.
    expect(write({ YINK_WAY_IN: '0', TLDRAW_SYNC_WAY_IN: '1' }).exitCode).toBe(0)
    const after_dual: NodeJS.ProcessEnv = { YINK_SETTINGS: file }
    yink_env(after_dual, root)
    expect(after_dual.TLDRAW_SYNC_WAY_IN).toBe('0')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
