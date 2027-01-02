import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import package_json from '../../package.json'
import {
  process_started,
  update_in_flight,
  update_launch,
  update_main,
  update_record_or_lock,
  update_record_read,
  update_record_write,
  updating_ms_max,
  version_latest,
  version_of_address,
} from './update'

const main = path.resolve(import.meta.dir, 'main.ts')

function run(root: string, latest: string, install: string, ...args: string[]) {
  fs.writeFileSync(path.join(root, 'latest'), latest)
  fs.writeFileSync(path.join(root, 'install.sh'), install)
  const ran = Bun.spawnSync([process.execPath, main, 'update', ...args], {
    env: {
      ...process.env,
      BOARD_DATA_DIR: path.join(root, 'data'),
      TLDRAW_SYNC_RELEASES_URL: `file://${path.join(root, 'latest')}`,
      TLDRAW_SYNC_INSTALL_URL: `file://${path.join(root, 'install.sh')}`,
      MARK: path.join(root, 'ran'),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return { code: ran.exitCode, out: ran.stdout.toString() }
}

function with_root(body: (root: string) => void | Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-update-'))
  return Promise.resolve(body(root)).finally(() => fs.rmSync(root, { recursive: true }))
}

test('a release address names its version, and nothing else does', async () => {
  const base = 'https://github.com/bout3fiddy/tldraw-sync/releases'
  expect(version_of_address(`${base}/tag/v0.1.1`)).toBe('0.1.1')
  expect(version_of_address(`${base}/tag/0.2.0`)).toBe('0.2.0')
  expect(version_of_address(`${base}/tag/v0.1`)).toBeNull()
  expect(version_of_address(`${base}/tag/v0.1.1/../../evil`)).toBeNull()
  expect(version_of_address(`${base}`)).toBeNull()

  await with_root((root) => {
    fs.writeFileSync(path.join(root, 'latest'), 'v1.2.3\n')
    return version_latest(`file://${path.join(root, 'latest')}`).then((version) => {
      expect(version).toBe('1.2.3')
    })
  })
})

test.skipIf(!['darwin', 'linux'].includes(process.platform))(
  'update runs the install line once a newer release is out, and keeps what became of it',
  () =>
    with_root((root) => {
      const here = package_json.version
      const marks = 'echo "$TLDRAW_SYNC_HOME" > "$MARK"'

      const same = run(root, `v${here}`, marks)
      expect(same.code).toBe(0)
      expect(same.out).toContain(`On ${here}, the latest. Nothing to do.`)
      expect(fs.existsSync(path.join(root, 'ran'))).toBe(false)

      const newer = run(root, 'v9.9.9', marks)
      expect(newer.code).toBe(0)
      expect(newer.out).toContain(`Updating ${here} to 9.9.9`)
      expect(newer.out).toContain('On 9.9.9. Agents carry on.')
      expect(fs.readFileSync(path.join(root, 'ran'), 'utf8').trim()).toBe(
        path.resolve(import.meta.dir, '../..'),
      )
      const done = update_record_read(path.join(root, 'data'))
      expect(done).toMatchObject({ state: 'done', from: here, to: '9.9.9' })

      const failing = 'echo "  ✗ The download stopped." >&2; exit 1'
      const failed = run(root, 'v9.9.9', failing, '--from-board')
      expect(failed.code).toBe(1)
      expect(failed.out).toBe('')
      const record = update_record_read(path.join(root, 'data'))
      expect(record).toMatchObject({ state: 'failed', from: here, to: '9.9.9' })
      expect(record?.words).toContain('The download stopped.')
    }),
)

test('a copy of the repository is updated with git, not by the install line', () => {
  const ran = Bun.spawnSync([process.execPath, main, 'update'], {
    env: { ...process.env, TLDRAW_SYNC_INSTALL_URL: undefined },
    stdout: 'pipe',
  })
  expect(ran.exitCode).toBe(1)
  expect(ran.stdout.toString()).toContain('git pull')
})

test('latest follows a renamed repository to the tag, without leaving the host', async () => {
  const calls: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      calls.push(path)
      const location =
        path === '/old/releases/latest' ? '/yink/releases/latest' :
        path === '/yink/releases/latest' ? '/yink/releases/tag/v1.0.1' :
        path === '/loop/releases/latest' ? path :
        path === '/bad/releases/latest' ? 'https://other.invalid/releases/tag/v9.9.9' :
        '/no-tag'
      return new Response(null, { status: 301, headers: { location } })
    },
  })
  try {
    const latest = (name: string) => version_latest(`${server.url}${name}/releases/latest`)
    expect(await latest('old')).toBe('1.0.1')
    expect(calls).toEqual(['/old/releases/latest', '/yink/releases/latest'])
    expect(await latest('yink')).toBe('1.0.1')
    expect(await latest('bad')).toBeNull()
    expect(await latest('unknown')).toBeNull()
    expect(await latest('loop')).toBeNull()
    expect(calls.filter((path) => path.startsWith('/loop'))).toHaveLength(4)
  } finally {
    server.stop(true)
  }
})

test('an empty installer cannot report a successful upgrade', () =>
  with_root((root) => {
    const ran = run(root, 'v9.9.9', '')
    expect(ran.code).toBe(1)
    expect(update_record_read(path.join(root, 'data'))?.state).toBe('failed')
  }))

test('asking for 1.12.0 selects that release even when already up to date', () =>
  with_root((root) => {
    const ran = run(root, package_json.version, 'test "$1" = 1.12.0', '1.12.0')
    expect(ran.code).toBe(0)
    expect(update_record_read(path.join(root, 'data'))).toMatchObject({
      state: 'done', to: '1.12.0',
    })
    const failed = run(root, package_json.version, 'exit 1', '1.12.0')
    expect(failed.code).not.toBe(0)
    expect(failed.out).toContain('untouched')
    expect(failed.out).toContain(path.join(root, 'data'))
  }))

async function with_update_env<T>(
  root: string,
  install_body: string,
  body: (ctx: { data: string; log: string; starts: () => number }) => Promise<T>,
): Promise<T> {
  const data = path.join(root, 'data')
  const home = path.join(root, 'home')
  const release = path.join(root, 'latest')
  const script = path.join(root, 'install.sh')
  const log = path.join(root, 'installs')
  fs.mkdirSync(data, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(release, '99.0.0\n')
  fs.writeFileSync(script, install_body.replaceAll('__LOG__', log))
  fs.chmodSync(script, 0o700)

  const keys = [
    'HOME', 'YINK_HOME', 'BOARD_DATA_DIR', 'YINK_SETTINGS',
    'TLDRAW_SYNC_RELEASES_URL', 'TLDRAW_SYNC_INSTALL_URL',
  ] as const
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  const starts = () =>
    fs.existsSync(log)
      ? fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === 'start').length
      : 0
  try {
    process.env.HOME = home
    process.env.YINK_HOME = home
    process.env.BOARD_DATA_DIR = data
    delete process.env.YINK_SETTINGS
    process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(release).href
    process.env.TLDRAW_SYNC_INSTALL_URL = pathToFileURL(script).href
    return await body({ data, log, starts })
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

test('concurrent yink update calls start only one installer', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nsleep 0.35\necho end >> '__LOG__'\nexit 0\n",
      async ({ starts }) => {
        const first = update_main([])
        const racing = update_main([])
        for (let waited = 0; waited < 3000 && starts() === 0; waited += 10) await Bun.sleep(10)
        expect(starts()).toBe(1)
        const late = await update_main([])
        const board_dup = await update_main(['--from-board'])
        const codes = await Promise.all([first, racing])
        expect(codes.sort()).toEqual([0, 1])
        expect(late).toBe(1)
        expect(board_dup).toBe(1)
        expect(starts()).toBe(1)
      },
    ),
  ))

test('board handoff runs --from-board while blocking CLI updates until it finishes', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        update_record_write(
          { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: Date.now() },
          data,
        )
        expect(await update_main([])).toBe(1)
        expect(starts()).toBe(0)

        expect(await update_main(['--from-board'])).toBe(0)
        expect(starts()).toBe(1)
        expect(update_record_read(data)).toMatchObject({ state: 'done', to: '99.0.0' })

        update_record_write(
          {
            state: 'updating',
            from: package_json.version,
            to: '99.0.0',
            at_ms: Date.now() - updating_ms_max - 1000,
          },
          data,
        )
        expect(await update_main([])).toBe(0)
        expect(starts()).toBe(2)
      },
    ),
  ))

test('a failed settings write in yink update records failure and allows immediate retry', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        const blocked = path.join(data, 'settings.json')
        fs.mkdirSync(blocked, { recursive: true })
        await expect(update_main([])).rejects.toThrow()
        expect(update_record_read(data)).toMatchObject({
          state: 'failed',
          to: '99.0.0',
          words: 'The update did not start.',
        })

        fs.rmdirSync(blocked)
        expect(await update_main([])).toBe(0)
        expect(starts()).toBe(1)
      },
    ),
  ))

test('a live updater keeps its lock past updating_ms_max until the process exits', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        const holder = Bun.spawn(['sleep', '60'])
        try {
          const aged = Date.now() - updating_ms_max - 1000
          const lock = {
            pid: holder.pid,
            started: process_started(holder.pid)!,
            token: '0123456789abcdef',
            to: '99.0.0',
            at_ms: aged,
          }
          expect(lock.started).toBeTruthy()
          fs.writeFileSync(path.join(data, 'update.lock'), JSON.stringify(lock))
          update_record_write(
            { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: aged },
            data,
          )
          const now = Date.now()
          expect(update_in_flight(update_record_or_lock(data, now), now)).toBe(true)
          expect(await update_main([])).toBe(1)
          expect(await update_main(['--from-board'])).toBe(1)
          expect(starts()).toBe(0)
        } finally {
          holder.kill()
          await holder.exited
        }
        expect(await update_main([])).toBe(0)
        expect(starts()).toBe(1)
      },
    ),
  ))

test('a stale lock whose PID was reused by another process is reclaimed', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        const holder = Bun.spawn(['sleep', '60'])
        try {
          const fresh = Date.now()
          fs.writeFileSync(
            path.join(data, 'update.lock'),
            JSON.stringify({
              pid: holder.pid,
              started: 'Thu Jan 1 00:00:00 1970',
              token: '0123456789abcdef',
              to: '99.0.0',
              at_ms: fresh,
            }),
          )
          expect(await update_main(['99.0.0'])).toBe(0)
          expect(starts()).toBe(1)

          const aged = Date.now() - updating_ms_max - 1000
          const legacy = {
            pid: holder.pid, token: 'fedcba9876543210', to: '99.0.0', at_ms: aged,
          }
          fs.writeFileSync(path.join(data, 'update.lock'), JSON.stringify(legacy))
          update_record_write(
            { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: aged },
            data,
          )
          expect(await update_main(['99.0.0'])).toBe(0)
          expect(starts()).toBe(2)
        } finally {
          holder.kill()
          await holder.exited
        }
      },
    ),
  ))

test('--from-board settles pre-lock lookup failure without clobbering a live lock', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data }) => {
        const missing = path.join(root, 'missing-release')
        process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(missing).href
        update_record_write(
          { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: Date.now() },
          data,
        )
        expect(await update_main(['--from-board'])).toBe(1)
        expect(update_record_read(data)).toMatchObject({ state: 'failed', to: '99.0.0' })

        const holder = Bun.spawn(['sleep', '60'])
        try {
          const lock = {
            pid: holder.pid,
            started: process_started(holder.pid)!,
            token: '0123456789abcdef',
            to: '99.0.0',
            at_ms: Date.now(),
          }
          fs.writeFileSync(path.join(data, 'update.lock'), JSON.stringify(lock))
          update_record_write(
            { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: Date.now() },
            data,
          )
          expect(await update_main(['--from-board'])).toBe(1)
          expect(update_record_read(data)?.state).toBe('updating')
        } finally {
          holder.kill()
          await holder.exited
        }
      },
    ),
  ))

test('--from-board keeps handoff at_ms so a post-lock crash settles the record to failed', () =>
  with_root((root) =>
    with_update_env(
      root,
      '#!/bin/sh\nkill -9 $PPID\n',
      async ({ data }) => {
        const bin = path.join(root, 'no-systemd')
        fs.mkdirSync(bin, { recursive: true })
        fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
        const saved_path = process.env.PATH
        process.env.PATH = `${bin}:${saved_path ?? '/usr/bin:/bin'}`
        try {
          const handoff = Date.now() - 1000
          update_record_write(
            { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: handoff },
            data,
          )
          update_launch(handoff)

          let record = update_record_read(data)
          for (let waited = 0; waited < 4000 && record?.state !== 'failed'; waited += 25) {
            await Bun.sleep(25)
            record = update_record_read(data)
          }
          expect(record).toMatchObject({ state: 'failed', to: '99.0.0' })
        } finally {
          if (saved_path === undefined) delete process.env.PATH
          else process.env.PATH = saved_path
        }
      },
    ),
  ))

test.skipIf(process.platform !== 'linux' || !fs.existsSync('/run/systemd/system'))(
  'a board updater killed after claiming its lock on the systemd path settles to failed',
  () =>
    with_root((root) =>
      with_update_env(
        root,
        `#!/bin/sh\necho start >> '__LOG__'\nkill -9 $PPID\n`,
        async ({ data, starts }) => {
          const bin = path.join(root, 'systemd-bin')
          fs.mkdirSync(bin, { recursive: true })
          fs.writeFileSync(
            path.join(bin, 'systemd-run'),
            [
              '#!/bin/sh',
              'unset UPDATE_HANDOFF_MS YINK_SETTINGS',
              'while [ "$#" -gt 0 ]; do',
              '  case "$1" in',
              '    --setenv=*)',
              '      pair="${1#--setenv=}"',
              '      key="${pair%%=*}"',
              '      val="${pair#*=}"',
              '      export "$key=$val"',
              '      ;;',
              '    --)',
              '      shift',
              '      break',
              '      ;;',
              '  esac',
              '  shift',
              'done',
              '"$@" </dev/null >/dev/null 2>&1 &',
              'exit 0',
            ].join('\n'),
            { mode: 0o700 },
          )
          const saved_path = process.env.PATH
          process.env.PATH = `${bin}:${saved_path ?? '/usr/bin:/bin'}`
          try {
            const handoff = Date.now() - 1000
            update_record_write(
              { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: handoff },
              data,
            )
            update_launch(handoff)

            let record = update_record_read(data)
            for (let waited = 0; waited < 4000 && record?.state !== 'failed'; waited += 25) {
              await Bun.sleep(25)
              record = update_record_read(data)
            }
            expect(starts()).toBe(1)
            expect(record).toMatchObject({ state: 'failed', to: '99.0.0' })
          } finally {
            if (saved_path === undefined) delete process.env.PATH
            else process.env.PATH = saved_path
          }
        },
      ),
    ),
)

test('a crashed aged updater settles the newer handoff it adopted', () =>
  with_root((root) => {
    const crash = path.join(root, 'crash')
    const install = [
      '#!/bin/sh',
      `echo start >> '__LOG__'`,
      `while [ ! -f '${crash}' ]; do sleep 0.02; done`,
      'kill -9 $PPID',
    ].join('\n')
    return with_update_env(root, install, async ({ data, starts }) => {
      const bin = path.join(root, 'no-systemd-adopt')
      fs.mkdirSync(bin, { recursive: true })
      fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
      let release_old!: () => void
      const held = new Promise<void>((resolve) => { release_old = resolve })
      let requests = 0
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch() {
          requests += 1
          if (requests === 1) await held
          return new Response(null, { status: 302, headers: { location: '/releases/tag/v99.0.0' } })
        },
      })
      const saved_path = process.env.PATH
      process.env.PATH = `${bin}:${saved_path ?? '/usr/bin:/bin'}`
      process.env.TLDRAW_SYNC_RELEASES_URL = `${server.url}releases/latest`
      try {
        const old_at = Date.now() - updating_ms_max - 1000
        update_record_write(
          { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: old_at },
          data,
        )
        update_launch(old_at)
        for (let w = 0; w < 4000 && requests === 0; w += 20) await Bun.sleep(20)
        expect(requests).toBe(1)

        const retry_at = Date.now()
        update_record_write(
          { state: 'updating', from: package_json.version, to: '99.0.0', at_ms: retry_at },
          data,
        )
        release_old()
        for (let w = 0; w < 4000 && starts() === 0; w += 20) await Bun.sleep(20)
        expect(starts()).toBe(1)
        expect(update_record_read(data)?.at_ms).toBe(retry_at)

        update_launch(retry_at)
        await Bun.sleep(250)
        fs.writeFileSync(crash, 'now')

        let record = update_record_read(data)
        for (let w = 0; w < 4000 && record?.state !== 'failed'; w += 25) {
          await Bun.sleep(25)
          record = update_record_read(data)
        }
        expect(record).toMatchObject({ state: 'failed', to: '99.0.0' })
        expect(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')).not.toContain('HANDOFF')
      } finally {
        release_old()
        server.stop(true)
        if (saved_path === undefined) delete process.env.PATH
        else process.env.PATH = saved_path
      }
    })
  }))

test('a downgrade before 2.0 keeps the context of the newest release', async () => {
  await with_root(async (root) => {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, '.tldraw-sync')
    const release = path.join(home, 'releases', '2.9.9.abc123')
    const context = path.join(root, 'tldraw-sync')
    fs.mkdirSync(release, { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(release, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(release, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(release, 'node_modules'))
    fs.mkdirSync(context, { recursive: true })
    fs.writeFileSync(path.join(context, 'profile.json'), '{"name":"Ada"}\n')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(install, '#!/bin/sh\nmkdir -p "$YINK_HOME/releases/$1.fixed"\nexit 0\n', {
      mode: 0o700,
    })
    const update = (env: Record<string, string>, version: string) =>
      Bun.spawnSync(
        [process.execPath, path.join(release, 'src', 'cli', 'main.ts'), 'update', version],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
            ...env,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
    const custom = path.join(root, 'custom-data')
    const downgraded = update({ BOARD_DATA_DIR: custom }, '1.13.0')
    expect(downgraded.exitCode, downgraded.stderr.toString()).toBe(0)
    expect(fs.lstatSync(path.join(custom, 'home'), { throwIfNoEntry: false })).toBeUndefined()
    const own = update({}, '1.13.0')
    expect(own.exitCode, own.stderr.toString()).toBe(0)
    const data = path.join(home, 'data')
    expect(fs.existsSync(path.join(data, 'home', 'profile.json'))).toBe(true)
    expect(fs.realpathSync(path.join(data, 'home'))).toBe(fs.realpathSync(context))
    expect(fs.readFileSync(path.join(data, 'home', 'profile.json'), 'utf8')).toBe(
      '{"name":"Ada"}\n',
    )
  })
}, 30_000)

test('the installer is not shown a kept release left half deleted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-update-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const data = path.join(home, 'data')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    const kept = path.join(home, 'releases', '1.13.0.kept00')
    const broken = path.join(home, 'releases', '1.13.0.gone00')
    fs.mkdirSync(data, { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    for (const folder of [kept, broken]) {
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(folder, 'dist', 'index.html'), '<!doctype html>')
    }
    fs.rmSync(path.join(broken, 'lib', 'yink.mjs'))
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    const body = '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n'
    fs.writeFileSync(install, body, { mode: 0o700 })
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: data,
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const seen = fs.readFileSync(mark, 'utf8')
    expect(seen).not.toContain('1.13.0.gone00')
    expect(seen).toContain('1.13.0.kept00')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release missing a page asset is discarded before the installer sees it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-update-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const data = path.join(home, 'data')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(data, { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    for (const [entry, present] of [
      ['1.13.0.half00', false],
      ['1.13.0.kept00', true],
    ] as const) {
      const folder = path.join(home, 'releases', entry)
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist', 'assets'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(
        path.join(folder, 'dist', 'index.html'),
        '<script type="module" src="/assets/index-abc123.js"></script>\n',
      )
      if (present) fs.writeFileSync(path.join(folder, 'dist', 'assets', 'index-abc123.js'), 'x\n')
    }
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(install, '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n', {
      mode: 0o700,
    })
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: data,
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const seen = fs.readFileSync(mark, 'utf8')
    expect(seen).not.toContain('1.13.0.half00')
    expect(seen).toContain('1.13.0.kept00')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a live stage another update is placing is not discarded', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-stage-'))
  const holder = Bun.spawn(['sleep', '60'])
  try {
    const home = path.join(root, 'home')
    const data = path.join(home, 'data')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    const stage = path.join(home, 'releases', '1.13.0.abc123')
    const gone = path.join(home, 'releases', '1.13.0.def456')
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(stage, { recursive: true })
    fs.mkdirSync(gone, { recursive: true })
    const local = Bun.spawnSync(
      ['ps', '-o', 'lstart=', '-p', String(holder.pid)],
      { env: { ...process.env, LC_ALL: 'C', TZ: 'America/New_York' } },
    ).stdout.toString().trim().replace(/\s+/gu, ' ')
    fs.writeFileSync(path.join(stage, '.staging'), `${holder.pid} ${local}\n`)
    fs.writeFileSync(path.join(gone, '.staging'), '999999 Mon Jan 1 00:00:00 2020\n')
    const repo = path.resolve(import.meta.dir, '../..')
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(install, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: data,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    expect(fs.existsSync(stage)).toBe(true)
    expect(fs.existsSync(gone)).toBe(false)
  } finally {
    holder.kill()
    await holder.exited
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a failed install keeps the last words written as its output closes', () =>
  with_root((root) => {
    const install = '#!/bin/sh\n(sleep 0.2; echo "The download stopped." >&2) &\nexit 1\n'
    const failed = run(root, 'v9.9.9', install, '--from-board')
    expect(failed.code).toBe(1)
    expect(failed.out).toBe('')
    const record = update_record_read(path.join(root, 'data'))
    expect(record).toMatchObject({ state: 'failed', from: package_json.version, to: '9.9.9' })
    expect(record?.words).toContain('The download stopped.')
  }))

test('a kept release whose staging marker names a reused PID is replaced', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-stage-reused-'))
  const holder = Bun.spawn(['sleep', '60'])
  try {
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    const repo = path.resolve(import.meta.dir, '../..')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const live_ms = Date.parse(`${process_started(holder.pid)!} UTC`)
    const at = new Date(live_ms - 2 * 60 * 60 * 1000)
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const months = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
    ]
    const day = String(at.getUTCDate()).padStart(2, ' ')
    const time = [at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()]
      .map((part) => String(part).padStart(2, '0'))
      .join(':')
    const started =
      `${days[at.getUTCDay()]} ${months[at.getUTCMonth()]} ${day} ` +
      `${time} ${at.getUTCFullYear()}`
    const bad = path.join(home, 'releases', '1.13.0.aaa000')
    fs.mkdirSync(path.join(bad, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(bad, 'dist', 'assets'), { recursive: true })
    fs.writeFileSync(
      path.join(bad, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(bad, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(
      path.join(bad, 'dist', 'index.html'),
      '<script type="module" src="/assets/index-abc123.js"></script>\n',
    )
    fs.writeFileSync(path.join(bad, '.staging'), `${holder.pid} ${started}\n`)
    const log = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: log,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const seen = fs.readFileSync(log, 'utf8').split('\n')
    expect(seen).not.toContain('1.13.0.aaa000')
  } finally {
    holder.kill()
    await holder.exited
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a leftover record for the running version does not block a CLI update', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        update_record_write(
          {
            state: 'updating',
            from: '0.0.1',
            to: package_json.version,
            at_ms: Date.now(),
          },
          data,
        )
        expect(await update_main(['99.0.0'])).toBe(0)
        expect(starts()).toBe(1)
        expect(update_record_read(data)).toMatchObject({ state: 'done', to: '99.0.0' })
      },
    ),
  ))

test('the update record and lock are not read through a link', () =>
  with_root((root) => {
    const data = path.join(root, 'data')
    const outside = path.join(root, 'outside.json')
    fs.mkdirSync(data)
    fs.writeFileSync(
      outside,
      JSON.stringify({ pid: process.pid, token: 'abc', to: '99.0.0', at_ms: Date.now() }),
    )
    fs.symlinkSync(outside, path.join(data, 'update.lock'))
    expect(update_record_or_lock(data)).toBeNull()
    fs.rmSync(path.join(data, 'update.lock'))
    fs.linkSync(outside, path.join(data, 'update.lock'))
    expect(update_record_or_lock(data)).toBeNull()
    fs.rmSync(path.join(data, 'update.lock'))
    fs.writeFileSync(
      outside,
      JSON.stringify({ state: 'failed', from: '1.0.0', to: '9.9.9', at_ms: Date.now() }),
    )
    fs.symlinkSync(outside, path.join(data, 'update.json'))
    expect(update_record_read(data)).toBeNull()
    fs.rmSync(path.join(data, 'update.json'))
    fs.linkSync(outside, path.join(data, 'update.json'))
    expect(update_record_read(data)).toBeNull()
  }))

test('a kept release whose manifest is a link or a second name is not kept', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-release-link-')))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const manifest = JSON.stringify({ name: 'yink', version: '1.13.0' })
    const make = (name: string, html = '<!doctype html>\n') => {
      const folder = path.join(home, 'releases', name)
      for (const sub of ['lib', 'dist']) fs.mkdirSync(path.join(folder, sub), { recursive: true })
      fs.writeFileSync(path.join(folder, 'package.json'), manifest)
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(folder, 'dist', 'index.html'), html)
      return folder
    }
    const link_in = (folder: string, rel: string, target: string) => {
      const child = path.join(folder, rel)
      fs.rmSync(child, { recursive: true, force: true })
      fs.symlinkSync(target, child, 'dir')
    }
    const outside = (name: string, file: string, body: string) => {
      const dir = path.join(root, name)
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, file), body)
      return dir
    }
    for (const name of ['one', 'two']) fs.writeFileSync(path.join(root, `${name}.json`), manifest)
    link_in(make('1.13.0.sym000'), 'package.json', path.join(root, 'one.json'))
    const hard = path.join(make('1.13.0.hard00'), 'package.json')
    fs.rmSync(hard, { force: true })
    fs.linkSync(path.join(root, 'two.json'), hard)
    make('1.13.0.kept00')
    make('1.13.0.empt00', '')
    make('1.13.0.blkn00', '   \n')
    link_in(make('1.13.0.lib000'), 'lib', outside('outside-lib', 'yink.mjs', 'x\n'))
    link_in(make('1.13.0.dst000'), 'dist', outside('outside-dist', 'index.html', 'x\n'))
    const ass = make('1.13.0.ass000', '<script src="/assets/app.js"></script>\n')
    link_in(ass, 'dist/assets', outside('outside-assets', 'app.js', 'x\n'))
    const body = '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n'
    fs.writeFileSync(path.join(root, 'install.sh'), body, { mode: 0o700 })
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: path.join(root, 'seen'),
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(path.join(root, 'install.sh')).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const names = fs.readFileSync(path.join(root, 'seen'), 'utf8').split('\n')
    expect(names).toContain('1.13.0.kept00')
    for (const gone of ['sym000', 'hard00', 'lib000', 'dst000', 'ass000', 'empt00', 'blkn00']) {
      expect(names).not.toContain(`1.13.0.${gone}`)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release missing a script page file is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-script-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist', 'assets'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(
      path.join(kept, 'dist', 'index.html'),
      '<script type="module" src="/assets/index-abc123.js"></script>\n' +
        '<script>localStorage.getItem("yink.kept.home")</script>\n',
    )
    fs.writeFileSync(
      path.join(kept, 'dist', 'assets', 'index-abc123.js'),
      'import "/assets/extra-xyz.js";\nconst doc = "/todos.length";\n',
    )
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const run = () => {
      const ran = Bun.spawnSync(
        [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            BOARD_DATA_DIR: path.join(home, 'data'),
            MARK: mark,
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
      expect(ran.exitCode, ran.stderr.toString()).toBe(0)
      return fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)
    }
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.writeFileSync(path.join(kept, 'dist', 'assets', 'extra-xyz.js'), 'export {}\n')
    expect(run()).toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release missing a page file outside assets is not selected', async () => {
  const { install_script_durable } = await import('./context_files')
  const script = install_script_durable(
    fs.readFileSync(path.resolve(import.meta.dir, '../../site/install'), 'utf8'),
  )
  const call = '\nmain "$@"'
  const at = script.lastIndexOf(call)
  expect(at).toBeGreaterThan(0)
  const functions = script.slice(0, at)
  for (const missing of ['manifest', 'sw', null] as const) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-page-'))
    try {
      const home = path.join(root, 'home')
      const tmp = path.join(root, 'tmp')
      const kept = path.join(home, 'releases', '1.13.0.keep01')
      fs.mkdirSync(tmp, { recursive: true })
      fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(kept, 'dist', 'assets'), { recursive: true })
      fs.writeFileSync(
        path.join(kept, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(
        path.join(kept, 'dist', 'index.html'),
        '<link rel="manifest" href="/manifest.webmanifest">\n' +
          '<script type="module" src="/assets/index-abc123.js"></script>\n',
      )
      fs.writeFileSync(
        path.join(kept, 'dist', 'assets', 'index-abc123.js'),
        'navigator.serviceWorker.register("/sw.js");\n',
      )
      if (missing !== 'manifest') {
        fs.writeFileSync(path.join(kept, 'dist', 'manifest.webmanifest'), '{}\n')
      }
      if (missing !== 'sw') fs.writeFileSync(path.join(kept, 'dist', 'sw.js'), 'x\n')
      const commands = `
        tty=no
        home=$YINK_HOME
        tmp=$YINK_TMP
        target_version=1.13.0
        row=''
        curl() { return 22; }
        row_put() { :; }
        download
        [ -L "$tmp/code" ] && readlink "$tmp/code"
      `
      const ran = Bun.spawnSync(['sh', '-c', `${functions}\n${commands}`], {
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          YINK_HOME: home,
          YINK_TMP: tmp,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 10_000,
      })
      expect(ran.stdout.toString().trim() === kept).toBe(missing === null)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('a kept release missing a referenced command file is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-command-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(
      path.join(kept, 'lib', 'yink.mjs'),
      "const entry = './picture_copy_thread.mjs'\nnew Worker(new URL(entry, import.meta.url))\n",
    )
    fs.writeFileSync(path.join(kept, 'dist', 'index.html'), '<!doctype html>\n')
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const run = () => {
      const ran = Bun.spawnSync(
        [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            BOARD_DATA_DIR: path.join(home, 'data'),
            MARK: mark,
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
      expect(ran.exitCode, ran.stderr.toString()).toBe(0)
      return fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)
    }
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.writeFileSync(path.join(kept, 'lib', 'picture_copy_thread.mjs'), 'export {}\n')
    expect(run()).toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release missing its demo page is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-demo-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(kept, 'dist', 'index.html'), '<!doctype html>\n')
    fs.rmSync(path.join(kept, 'dist', 'demo.html'), { force: true })
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const seen = fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)
    expect(seen).not.toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

import { afterEach, beforeEach } from 'bun:test'

const write_file_plain = fs.writeFileSync

beforeEach(() => {
  fs.writeFileSync = ((...args: Parameters<typeof fs.writeFileSync>) => {
    const done = write_file_plain(...args)
    const file = args[0]
    if (typeof file === 'string' && path.basename(file) === 'index.html') {
      const parent = path.dirname(file)
      const demo = path.join(parent, 'demo.html')
      if (
        path.basename(parent) === 'dist' &&
        fs.existsSync(path.join(path.dirname(parent), 'package.json')) &&
        !fs.existsSync(demo)
      ) {
        write_file_plain(demo, '<!doctype html>\n')
      }
    }
    return done
  }) as typeof fs.writeFileSync
})

afterEach(() => {
  fs.writeFileSync = write_file_plain
})

test('a board data folder made by the updater is owner-only despite umask', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-mode-'))
  const old_umask = process.umask(0o002)
  try {
    const fresh = path.join(root, 'fresh')
    update_record_write(
      { state: 'updating', from: '2.0.0', to: '2.1.0', at_ms: 1_000_000 },
      fresh,
    )
    expect(fs.statSync(fresh).mode & 0o077).toBe(0)

    const loose = path.join(root, 'loose')
    fs.mkdirSync(loose, { mode: 0o700 })
    fs.chmodSync(loose, 0o775)
    update_record_write(
      { state: 'done', from: '2.0.0', to: '2.1.0', at_ms: 1_000_000 },
      loose,
    )
    expect(fs.statSync(loose).mode & 0o077).toBe(0)
    expect(fs.statSync(root).mode & 0o077).toBe(0)
  } finally {
    process.umask(old_umask)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function dead_process_id(): number {
  for (let pid = 999_000; pid < 1_000_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') return pid
    }
  }
  throw new Error('no unused process id was found')
}

test('writing the update record sweeps dead partials and keeps a live one', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-orphan-'))
  const held = path.join(folder, 'update.json')
  const orphan = `${held}.${dead_process_id()}.abcdef012345.partial`
  const live = `${held}.${process.pid}.abcdef012345.partial`
  const record = { state: 'done' as const, from: '1.0.0', to: '1.0.1', at_ms: 1 }
  try {
    fs.writeFileSync(orphan, 'stale', { mode: 0o600 })
    fs.writeFileSync(live, 'live', { mode: 0o600 })
    update_record_write(record, folder)
    expect(update_record_read(folder)).toEqual(record)
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a kept release with a linked file in lib is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-lib-link-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const outside = path.join(root, 'outside.mjs')
    fs.writeFileSync(outside, 'export {}\n')
    const make = (name: string) => {
      const folder = path.join(home, 'releases', name)
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(folder, 'dist', 'index.html'), '<!doctype html>\n')
      fs.writeFileSync(path.join(folder, 'dist', 'demo.html'), '<!doctype html>\n')
      return folder
    }
    const linked = make('1.13.0.keep01')
    fs.symlinkSync(outside, path.join(linked, 'lib', 'extra.mjs'))
    const hard = make('1.13.0.hard01')
    fs.linkSync(outside, path.join(hard, 'lib', 'extra.mjs'))
    const alias = make('1.13.0.alias1')
    fs.symlinkSync('yink.mjs', path.join(alias, 'lib', 'tldraw-sync.mjs'))
    fs.writeFileSync(
      path.join(root, 'install.sh'),
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: path.join(root, 'seen'),
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(path.join(root, 'install.sh')).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const names = fs.readFileSync(path.join(root, 'seen'), 'utf8').split('\n')
    expect(names).toContain('1.13.0.alias1')
    expect(names).not.toContain('1.13.0.keep01')
    expect(names).not.toContain('1.13.0.hard01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept tldraw-sync release checks the yink entry it runs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-entry-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'tldraw-sync', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'tldraw-sync.mjs'), 'export {}\n')
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), "import './missing.mjs'\n")
    fs.writeFileSync(path.join(kept, 'dist', 'index.html'), '<!doctype html>\n')
    fs.writeFileSync(path.join(kept, 'dist', 'demo.html'), '<!doctype html>\n')
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const run = () => {
      const ran = Bun.spawnSync(
        [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            BOARD_DATA_DIR: path.join(home, 'data'),
            MARK: mark,
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
      expect(ran.exitCode, ran.stderr.toString()).toBe(0)
      return fs.readFileSync(mark, 'utf8').split('\n')
    }
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.rmSync(path.join(kept, 'lib', 'yink.mjs'))
    fs.mkdirSync(path.join(kept, 'lib', 'yink.mjs'))
    expect(run()).toContain('1.13.0.keep01')
    fs.rmSync(path.join(kept, 'lib', 'yink.mjs'), { recursive: true })
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), 'export {}\n')
    expect(run()).toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release whose command imports a plain script outside lib is discarded', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-command-js-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), "import '../outside.js'\n")
    fs.writeFileSync(path.join(kept, 'outside.js'), 'export {}\n')
    fs.writeFileSync(path.join(kept, 'dist', 'index.html'), '<!doctype html>\n')
    fs.writeFileSync(path.join(kept, 'dist', 'demo.html'), '<!doctype html>\n')
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    expect(fs.readFileSync(mark, 'utf8').split('\n')).not.toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('an update record stays saved after the power goes at once', async () => {
  const { Clock } = await import('../simulation/outside/clock')
  const { Files } = await import('../simulation/outside/files')
  const { FilesApi } = await import('../simulation/outside/files_api')
  const calls = ['readFileSync', 'statSync', 'writeFileSync', 'rmSync', 'openSync', 'closeSync',
    'fsyncSync', 'renameSync', 'mkdirSync', 'fstatSync', 'readSync', 'existsSync', 'lstatSync',
    'unlinkSync', 'readdirSync', 'chmodSync']
  const now_ms = 1_000_000
  const uid = process.getuid?.() ?? 501
  const files = new Files(() => now_ms, uid)
  const caller = {
    uid, gone: false, umask: 0o022, cwd: '/', check: () => {}, changing: () => {},
    changed: () => {}, output: () => {},
  }
  const owner = { gone: false, enter: (run: () => void) => run() }
  const api = new FilesApi(files, caller, new Clock(now_ms), () => 'abc', () => 0, owner)
  const sim = api.api as Record<string, unknown>
  const real = fs as unknown as Record<string, unknown>
  const held = new Map<string, unknown>()
  const directory = '/home/person/board'
  files.make_folder(directory, 0o700, uid)
  files.make_file(
    `${directory}/update.json`,
    JSON.stringify({ state: 'updating', from: '1.0.0', to: '2.0.0', at_ms: 1_000 }),
    0o600,
    uid,
  )
  for (const name of calls) {
    if (typeof real[name] === 'function') held.set(name, real[name])
    if (typeof sim[name] === 'function') real[name] = sim[name]
  }
  let kept: ReturnType<typeof update_record_read> = null
  try {
    update_record_write(
      { state: 'done', from: '1.0.0', to: '2.0.0', at_ms: 2_000 },
      directory,
    )
    files.power_cut(() => 0)
    kept = update_record_read(directory)
  } finally {
    for (const [name, call] of held) real[name] = call
  }
  expect(kept).toMatchObject({
    state: 'done', to: '2.0.0', at_ms: 2_000,
  })
})

test('a kept release with a linked tool file is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-tool-link-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const outside = path.join(root, 'outside.py')
    const outside_dir = path.join(root, 'outside-dir')
    fs.writeFileSync(outside, 'print("outside")\n')
    fs.mkdirSync(outside_dir)
    const make = (name: string) => {
      const folder = path.join(home, 'releases', name)
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'tools'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(folder, 'dist', 'index.html'), '<!doctype html>\n')
      fs.writeFileSync(path.join(folder, 'dist', 'demo.html'), '<!doctype html>\n')
      fs.writeFileSync(path.join(folder, 'tools', 'hear.py'), 'print("ok")\n')
      return folder
    }
    make('1.13.0.keep00')
    const linked = make('1.13.0.keep01')
    fs.rmSync(path.join(linked, 'tools', 'hear.py'))
    fs.symlinkSync(outside, path.join(linked, 'tools', 'hear.py'))
    const hard = make('1.13.0.hard01')
    fs.rmSync(path.join(hard, 'tools', 'hear.py'))
    fs.linkSync(outside, path.join(hard, 'tools', 'hear.py'))
    const dir = make('1.13.0.dir001')
    fs.rmSync(path.join(dir, 'tools'), { recursive: true })
    fs.symlinkSync(outside_dir, path.join(dir, 'tools'), 'dir')
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(install, '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n', {
      mode: 0o700,
    })
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const names = fs.readFileSync(mark, 'utf8').split('\n')
    expect(names).toContain('1.13.0.keep00')
    expect(names).not.toContain('1.13.0.keep01')
    expect(names).not.toContain('1.13.0.hard01')
    expect(names).not.toContain('1.13.0.dir001')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('an unreadable live update lock refuses a second updater and stays', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        const lock = path.join(data, 'update.lock')
        const holder = Bun.spawn(['sleep', '60'])
        const original = JSON.stringify({
          pid: holder.pid,
          started: process_started(holder.pid),
          token: '0123456789abcdef',
          to: '99.0.0',
          at_ms: Date.now(),
        })
        fs.writeFileSync(lock, original, { mode: 0o600 })
        const { spyOn } = await import('bun:test')
        const real_open = fs.openSync
        const spy = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
          if (typeof args[0] === 'string' && args[0].endsWith('/update.lock')) {
            throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
          }
          return (real_open as (...open_args: unknown[]) => unknown)(...args)
        }) as typeof fs.openSync)
        try {
          expect(await update_main(['99.0.0'])).toBe(1)
          expect(starts()).toBe(0)
          expect(fs.readFileSync(lock, 'utf8')).toBe(original)
        } finally {
          spy.mockRestore()
          holder.kill()
          await holder.exited
        }
      },
    ),
  ))

test('a kept release whose nested module imports outside lib is discarded', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-nested-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib', 'nested'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), "import './nested/worker.js'\n")
    fs.writeFileSync(path.join(kept, 'lib', 'nested', 'worker.js'), "import '../../outside.js'\n")
    fs.writeFileSync(path.join(kept, 'outside.js'), 'export {}\n')
    fs.writeFileSync(path.join(kept, 'dist', 'index.html'), '<!doctype html>\n')
    fs.writeFileSync(path.join(kept, 'dist', 'demo.html'), '<!doctype html>\n')
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const run = () => {
      const ran = Bun.spawnSync(
        [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            BOARD_DATA_DIR: path.join(home, 'data'),
            MARK: mark,
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
      expect(ran.exitCode, ran.stderr.toString()).toBe(0)
      return fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)
    }
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.writeFileSync(path.join(kept, 'lib', 'nested', 'worker.js'), 'export {}\n')
    expect(run()).toContain('1.13.0.keep01')
    fs.writeFileSync(path.join(kept, 'lib', 'nested', 'worker.js'),
      "require('../../../evil')\n")
    expect(run()).not.toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release missing a tool its command runs is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-tool-run-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(
      path.join(kept, 'lib', 'yink.mjs'),
      'const hear = path.join(root, "tools", "hear.py")\n',
    )
    fs.writeFileSync(path.join(kept, 'dist', 'index.html'), '<!doctype html>\n')
    fs.writeFileSync(path.join(kept, 'dist', 'demo.html'), '<!doctype html>\n')
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const run = () => {
      const ran = Bun.spawnSync(
        [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            BOARD_DATA_DIR: path.join(home, 'data'),
            MARK: mark,
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
      expect(ran.exitCode, ran.stderr.toString()).toBe(0)
      return fs.readFileSync(mark, 'utf8').split('\n')
    }
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.mkdirSync(path.join(kept, 'tools'), { recursive: true })
    fs.writeFileSync(path.join(kept, 'tools', 'hear.py'), 'print("ok")\n')
    expect(run()).toContain('1.13.0.keep01')
    fs.rmSync(path.join(kept, 'tools'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'tldraw-sync', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'tldraw-sync.mjs'), 'export {}\n')
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.mkdirSync(path.join(kept, 'tools'), { recursive: true })
    fs.writeFileSync(path.join(kept, 'tools', 'hear.py'), 'print("ok")\n')
    expect(run()).toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release with a cut compressed page is discarded before use', async () => {
  const zlib = await import('node:zlib')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-packed-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const kept = path.join(home, 'releases', '1.13.0.keep01')
    fs.mkdirSync(path.join(kept, 'lib'), { recursive: true })
    fs.mkdirSync(path.join(kept, 'dist', 'assets'), { recursive: true })
    fs.writeFileSync(
      path.join(kept, 'package.json'),
      JSON.stringify({ name: 'yink', version: '1.13.0' }),
    )
    fs.writeFileSync(path.join(kept, 'lib', 'yink.mjs'), 'export {}\n')
    fs.writeFileSync(
      path.join(kept, 'dist', 'index.html'),
      '<script type="module" src="/assets/app-abc123.js"></script>\n',
    )
    fs.writeFileSync(path.join(kept, 'dist', 'demo.html'), '<!doctype html>\n')
    const words = 'export const app = "kept-page-words"\n'
    fs.writeFileSync(path.join(kept, 'dist', 'assets', 'app-abc123.js'), words)
    const packed = zlib.brotliCompressSync(Buffer.from(words))
    const br = path.join(kept, 'dist', 'assets', 'app-abc123.js.br')
    fs.writeFileSync(br, packed.subarray(0, packed.byteLength >> 1))
    const mark = path.join(root, 'seen')
    fs.writeFileSync(
      path.join(root, 'install.sh'),
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const run = () => {
      const ran = Bun.spawnSync(
        [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
        {
          cwd: root,
          env: {
            HOME: root,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            BOARD_DATA_DIR: path.join(home, 'data'),
            MARK: mark,
            TLDRAW_SYNC_INSTALL_URL: pathToFileURL(path.join(root, 'install.sh')).href,
          },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 20_000,
        },
      )
      expect(ran.exitCode, ran.stderr.toString()).toBe(0)
      return fs.readFileSync(mark, 'utf8').split('\n')
    }
    expect(run()).not.toContain('1.13.0.keep01')
    fs.renameSync(`${kept}.incomplete`, kept)
    fs.writeFileSync(br, packed)
    expect(run()).toContain('1.13.0.keep01')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release importing an absolute script outside lib is discarded', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yink-kept-absolute-')))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const outside = path.join(root, 'outside.mjs')
    fs.writeFileSync(outside, 'export {}\n')
    const make = (name: string, command: string) => {
      const folder = path.join(home, 'releases', name)
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), command)
      fs.writeFileSync(path.join(folder, 'dist', 'index.html'), '<!doctype html>\n')
      fs.writeFileSync(path.join(folder, 'dist', 'demo.html'), '<!doctype html>\n')
      return folder
    }
    make('1.13.0.keep01', `import ${JSON.stringify(outside)}\n`)
    make('1.13.0.keep02', `import ${JSON.stringify(pathToFileURL(outside).href)}\n`)
    const inside = make('1.13.0.keep03', 'export {}\n')
    const worker = path.join(inside, 'lib', 'worker.mjs')
    fs.writeFileSync(worker, 'export {}\n')
    fs.writeFileSync(path.join(inside, 'lib', 'yink.mjs'), `import ${JSON.stringify(worker)}\n`)
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const names = fs.readFileSync(mark, 'utf8').split('\n')
    expect(names).not.toContain('1.13.0.keep01')
    expect(names).not.toContain('1.13.0.keep02')
    expect(names).toContain('1.13.0.keep03')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('an update record stays usable when its folder sync fails after rename', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-sync-'))
  const record = { state: 'updating' as const, from: '1.0.0', to: '1.0.1', at_ms: 1 }
  const real = fs.fsyncSync
  let failed = false
  fs.fsyncSync = ((descriptor: number) => {
    if (!failed && fs.fstatSync(descriptor).isDirectory()) {
      failed = true
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return real(descriptor)
  }) as typeof real
  try {
    expect(() => update_record_write(record, folder)).not.toThrow()
    expect(update_record_read(folder)).toEqual(record)
  } finally {
    fs.fsyncSync = real
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('two boards sharing one installation run at most one updater', async () => {
  const repo = path.resolve(import.meta.dir, '../..')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-one-updater-'))
  try {
    const home = path.join(root, 'home')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    const data_a = path.join(home, 'data')
    const data_b = path.join(root, 'other-data')
    const latest = path.join(root, 'latest')
    const installer = path.join(root, 'install.sh')
    const log = path.join(root, 'runs')
    const go = path.join(root, 'go')
    fs.mkdirSync(data_a, { recursive: true })
    fs.mkdirSync(data_b, { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    fs.writeFileSync(latest, '9.9.9\n')
    fs.writeFileSync(installer, [
      '#!/bin/sh',
      `printf 'start\\n' >> ${JSON.stringify(log)}`,
      `starts=$(grep -c '^start$' ${JSON.stringify(log)} || true)`,
      `[ "$starts" -lt 2 ] || touch ${JSON.stringify(go)}`,
      'i=0',
      `while [ ! -f ${JSON.stringify(go)} ] && [ "$i" -lt 100 ]; do`,
      '  sleep 0.02',
      '  i=$((i + 1))',
      'done',
      `printf 'end\\n' >> ${JSON.stringify(log)}`,
    ].join('\n'), { mode: 0o700 })
    const launch = (data: string) => Bun.spawn(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '9.9.9'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: data,
          TLDRAW_SYNC_RELEASES_URL: pathToFileURL(latest).href,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(installer).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [first, second] = [launch(data_a), launch(data_b)]
    await Promise.all([first.exited, second.exited])
    const events = fs.readFileSync(log, 'utf8').trim().split('\n')
    let active = 0
    let most = 0
    for (const event of events) {
      active += event === 'start' ? 1 : -1
      most = Math.max(most, active)
    }
    expect(most).toBe(1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('a kept release importing a missing Python tool is discarded before use', () =>
  with_root((root) => {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const releases = path.join(home, 'releases')
    const runner = path.join(releases, '2.9.9.run000')
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    const make = (name: string, cleanup: boolean) => {
      const folder = path.join(releases, name)
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'tools'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(folder, 'dist', 'index.html'), '<!doctype html>\n')
      fs.writeFileSync(path.join(folder, 'dist', 'demo.html'), '<!doctype html>\n')
      fs.writeFileSync(
        path.join(folder, 'tools', 'hear.py'),
        'from voice_cleanup import yink_env\n',
      )
      if (cleanup) {
        fs.writeFileSync(
          path.join(folder, 'tools', 'voice_cleanup.py'),
          'def yink_env(): pass\n',
        )
      }
    }
    make('1.13.0.good01', true)
    make('1.13.0.bad001', false)
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: path.join(home, 'data'),
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const seen = fs.readFileSync(mark, 'utf8').split('\n')
    expect(seen).toContain('1.13.0.good01')
    expect(seen).not.toContain('1.13.0.bad001')
  }), 30_000)

test('an expired partial with live reused process id is swept', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-expired-'))
  const file = path.join(folder, `update.json.${process.pid}.abcdef012345.partial`)
  try {
    fs.writeFileSync(file, 'stale', { mode: 0o600 })
    const old = new Date(Date.now() - updating_ms_max - 1000)
    fs.utimesSync(file, old, old)
    expect(update_record_read(folder)).toBeNull()
    expect(fs.existsSync(file)).toBe(false)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('an unwritable data folder claims no remote name', async () => {
  const { https_setup } = await import('./install_https')
  const { identity_read } = await import('../server/own_name')
  const claimed = { name: 'k3f9q2mz7x4c.yink.app', secret: 'c'.repeat(64) }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-https-unwritable-'))
  const directory = path.join(root, 'data')
  fs.mkdirSync(directory, { mode: 0o700 })
  let claims = 0
  const names = {
    claim: async () => {
      claims += 1
      return claimed
    },
    handshake: async () => `${'b'.repeat(26)}.yink.app`,
  }
  const options = () => ({
    directory,
    names,
    port: null,
    handshake: async () => null,
    wait: async () => {},
    say: () => {},
  })
  try {
    expect(await https_setup(options())).toBe('not_running')
    expect(claims).toBe(1)
    expect(identity_read(directory)).toEqual(claimed)
    fs.rmSync(path.join(directory, 'https.name'))
    fs.chmodSync(directory, 0o500)
    expect(await https_setup(options())).toBe('no_name')
    expect(claims).toBe(1)
  } finally {
    fs.chmodSync(directory, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('one transient identity read failure still pairs over HTTPS', async () => {
  const { https_setup } = await import('./install_https')
  const { identity_write } = await import('../server/own_name')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-https-transient-'))
  identity_write(directory, { name: 'k3f9q2mz7x4c.yink.app', secret: 'c'.repeat(64) })
  const handshake_url = `https://${'b'.repeat(26)}.yink.app`
  const real = fs.readSync
  let reads = 0
  try {
    fs.readSync = ((...args: Parameters<typeof real>) => {
      reads += 1
      if (reads === 1) {
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return real(...args)
    }) as typeof fs.readSync
    const outcome = await https_setup({
      directory,
      names: {
        claim: async () => {
          throw new Error('not asked')
        },
        handshake: async () => {
          throw new Error('not asked')
        },
      },
      port: 50041,
      handshake: async () => handshake_url,
      wait: async () => {},
      say: () => {},
    })
    expect(outcome).toBe('handshake')
  } finally {
    fs.readSync = real
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an expired staged recording with a reused pid is swept', async () => {
  const { staged_sweep } = await import('./listen_ear')
  const ears = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ear-reused-')))
  const holder = Bun.spawn(['sleep', '60'])
  const came = process.env.TMPDIR
  try {
    process.env.TMPDIR = ears
    const staged = path.join(ears, `board-ear-abcdef01-${holder.pid}-ABC123`)
    fs.mkdirSync(staged, { mode: 0o700 })
    fs.writeFileSync(path.join(staged, 'clip.webm'), 'bytes', { mode: 0o600 })
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    fs.utimesSync(staged, old, old)
    staged_sweep()
    expect(fs.existsSync(staged)).toBe(false)
  } finally {
    if (came === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = came
    holder.kill()
    await holder.exited
    fs.rmSync(ears, { recursive: true, force: true })
  }
})

test('an all-digit hex working copy is aged rather than read as a pid', async () => {
  const { temps_swept } = await import('./context_files')
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'temps-sweep-probe-')))
  try {
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    const fresh_digits = path.join(folder, 'giphy.toml.1234567890123456.tmp')
    const with_letters = path.join(folder, 'giphy.toml.0123456789abcdef.tmp')
    const live_pid = path.join(folder, `giphy.toml.${process.pid}.tmp`)
    const stale_safe = path.join(folder, 'giphy.toml.8765432109876543.tmp')
    const stale_big = path.join(folder, 'giphy.toml.9876543210987654.tmp')
    for (const file of [fresh_digits, with_letters, live_pid, stale_safe, stale_big]) {
      fs.writeFileSync(file, 'working copy\n', { mode: 0o600 })
    }
    fs.utimesSync(stale_safe, old, old)
    fs.utimesSync(stale_big, old, old)
    temps_swept(folder, (base) => base === 'giphy.toml')
    expect(fs.existsSync(with_letters)).toBe(true)
    expect(fs.existsSync(live_pid)).toBe(true)
    expect(fs.existsSync(stale_safe)).toBe(false)
    expect(fs.existsSync(stale_big)).toBe(false)
    expect(fs.existsSync(fresh_digits)).toBe(true)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

test('a kept release missing a referenced image asset is discarded before use', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-update-'))
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const data = path.join(home, 'data')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    fs.mkdirSync(data, { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    for (const [entry, kind] of [
      ['1.13.0.half00', 'apng'],
      ['1.13.0.gone00', 'gif'],
      ['1.13.0.move00', 'webm'],
      ['1.13.0.kept00', 'png'],
    ] as const) {
      const folder = path.join(home, 'releases', entry)
      fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
      fs.mkdirSync(path.join(folder, 'dist', 'assets'), { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'package.json'),
        JSON.stringify({ name: 'yink', version: '1.13.0' }),
      )
      fs.writeFileSync(path.join(folder, 'lib', 'yink.mjs'), 'export {}\n')
      fs.writeFileSync(path.join(folder, 'dist', 'demo.html'), '<!doctype html>')
      fs.writeFileSync(
        path.join(folder, 'dist', 'index.html'),
        `<!doctype html><img src="/assets/logo.${kind}" alt="logo">\n`,
      )
      if (kind === 'png') {
        fs.writeFileSync(path.join(folder, 'dist', 'assets', `logo.${kind}`), 'x\n')
      }
    }
    const mark = path.join(root, 'seen')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(install, '#!/bin/sh\nls -A "$YINK_HOME/releases" > "$MARK"\nexit 0\n', {
      mode: 0o700,
    })
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update', '1.13.0'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: data,
          MARK: mark,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode, ran.stderr.toString()).toBe(0)
    const seen = fs.readFileSync(mark, 'utf8')
    for (const entry of ['1.13.0.half00', '1.13.0.gone00', '1.13.0.move00']) {
      expect(seen).not.toContain(entry)
    }
    expect(seen).toContain('1.13.0.kept00')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('yink update keeps using a custom YINK_SETTINGS file', () => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'yink-update-custom-settings-')),
  )
  try {
    const repo = path.resolve(import.meta.dir, '../..')
    const home = path.join(root, 'home')
    const data = path.join(home, 'data')
    const runner = path.join(home, 'releases', '2.9.9.run000')
    const custom = path.join(root, 'custom', 'settings.json')
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(path.dirname(custom), { recursive: true })
    fs.cpSync(path.join(repo, 'src'), path.join(runner, 'src'), { recursive: true })
    fs.copyFileSync(path.join(repo, 'package.json'), path.join(runner, 'package.json'))
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(runner, 'node_modules'), 'dir')
    fs.writeFileSync(custom, JSON.stringify({ YINK_PORT: '8444' }), { mode: 0o600 })
    const latest = path.join(root, 'latest')
    fs.writeFileSync(latest, '9.9.9\n')
    const mark = path.join(root, 'mark')
    const install = path.join(root, 'install.sh')
    fs.writeFileSync(
      install,
      '#!/bin/sh\nprintf \'%s\' "$YINK_SETTINGS" > "$MARK"\nexit 0\n',
      { mode: 0o700 },
    )
    const ran = Bun.spawnSync(
      [process.execPath, path.join(runner, 'src', 'cli', 'main.ts'), 'update'],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          BOARD_DATA_DIR: data,
          YINK_HOME: home,
          YINK_SETTINGS: custom,
          MARK: mark,
          TLDRAW_SYNC_RELEASES_URL: pathToFileURL(latest).href,
          TLDRAW_SYNC_INSTALL_URL: pathToFileURL(install).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 20_000,
      },
    )
    expect(ran.exitCode).toBe(0)
    expect(fs.existsSync(mark)).toBe(true)
    const recorded = fs.readFileSync(mark, 'utf8')
    const inside = recorded.startsWith(root + path.sep) ? recorded.slice(root.length + 1) : recorded
    expect(inside).toBe(path.join('custom', 'settings.json'))
    expect(fs.existsSync(path.join(home, 'settings.json'))).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('future-stamped update files expire without weakening fresh write grace', () =>
  with_root((root) =>
    with_update_env(
      root,
      "#!/bin/sh\necho start >> '__LOG__'\nexit 0\n",
      async ({ data, starts }) => {
        const lock = path.join(data, 'update.lock')
        const reclaim = `${lock}.reclaim`
        const partial = path.join(data, `update.json.${process.pid}.abcdef012345.partial`)
        const future = new Date(Date.now() + 60 * 60 * 1000)
        fs.writeFileSync(lock, '', { mode: 0o600 })
        fs.writeFileSync(reclaim, `${process.pid}\n`, { mode: 0o600 })
        fs.writeFileSync(partial, 'cut off', { mode: 0o600 })
        for (const file of [lock, reclaim, partial]) fs.utimesSync(file, future, future)
        expect(await update_main(['99.0.0'])).toBe(0)
        expect(starts()).toBe(1)
        expect(fs.existsSync(partial)).toBe(false)

        fs.writeFileSync(lock, '', { mode: 0o600 })
        const soon = new Date(Date.now() + 500)
        fs.utimesSync(lock, soon, soon)
        expect(await update_main(['99.0.0'])).toBe(1)
        expect(starts()).toBe(1)
      },
    ),
  ), 15_000)
