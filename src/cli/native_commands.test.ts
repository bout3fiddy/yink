import { afterAll, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { which } from '../runtime/runtime'

const directories: string[] = []

afterAll(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

async function bundle_make(): Promise<string> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-edit-runtime-'))
  directories.push(directory)
  const target = path.join(import.meta.dir, 'native_commands.ts')
  const entry = path.join(directory, 'entry.ts')
  const outdir = path.join(directory, 'out')
  fs.writeFileSync(
    entry,
    `import { native_edit } from ${JSON.stringify(target)}\n` +
      `const outcome = await native_edit(1, {} as never, { file: '-' })\n` +
      `process.stdout.write(JSON.stringify(outcome))\n`,
  )
  const built = await Bun.build({
    entrypoints: [entry],
    target: 'node',
    format: 'esm',
    outdir,
    naming: 'entry.mjs',
  })
  expect(built.success).toBe(true)
  return path.join(outdir, 'entry.mjs')
}

function run_entry(runtime: string, bundle: string, input: string) {
  return spawnSync(runtime, [bundle], { input, encoding: 'utf8', timeout: 15_000 })
}

test('an edit from stdin is read on Node as well as Bun', async () => {
  const node = which('node')
  expect(node).not.toBeNull()
  const bundle = await bundle_make()

  for (const runtime of [node ?? '', process.execPath]) {
    const not_json = run_entry(runtime, bundle, 'not json')
    expect(not_json.stderr).toBe('')
    expect(not_json.status).toBe(0)
    expect(JSON.parse(not_json.stdout)).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message: 'The edit file is not JSON.',
    })

    const bad_request = run_entry(runtime, bundle, '{"request_id":"bad"}')
    expect(bad_request.stderr).toBe('')
    expect(bad_request.status).toBe(0)
    expect(JSON.parse(bad_request.stdout)).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message: 'request_id is 8 to 64 letters, digits, - or _.',
    })
  }
})

test('a forward wall-clock correction keeps scenes within their grace', async () => {
  const { outputs_prune, scene_kept_ms } = await import('./native_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-kept-')))
  directories.push(root)
  const native = path.join(root, 'sessions', 'acc4ecca1f00000c', 'native')
  fs.mkdirSync(native, { recursive: true })
  const now = Date.now()
  const at = (name: string, age_ms: number) => {
    const file = path.join(native, name)
    fs.writeFileSync(file, '{}')
    const seconds = (now - age_ms) / 1000
    fs.utimesSync(file, seconds, seconds)
    return file
  }
  const building = at('scene-1-1.json', 60_000)
  const written = at('scene-2-2.json', 0)
  const other = path.join(root, 'sessions', '6a4e7f0b7700000e', 'native')
  fs.mkdirSync(other, { recursive: true })
  const sibling = path.join(other, 'scene-1-1.json')
  fs.writeFileSync(sibling, '{}')
  const sibling_seconds = (now - 60_000) / 1000
  fs.utimesSync(sibling, sibling_seconds, sibling_seconds)
  outputs_prune(written, now, null)
  expect(fs.existsSync(building)).toBe(true)
  outputs_prune(written, now + scene_kept_ms + 1_000, null)
  expect(fs.existsSync(building)).toBe(true)
  expect(fs.existsSync(sibling)).toBe(true)
})

test('a listener staging a recording is not a refused command changing files', async () => {
  await import('../simulation/steps/all')
  const { Files } = await import('../simulation/outside/files')
  const { nothing_changes } = await import('../simulation/steps/agents/limits')
  const { staged_open } = await import('./listen_ear')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-listener-'))
  directories.push(tmp)
  const came = process.env.TMPDIR
  process.env.TMPDIR = tmp
  let directory: string
  try {
    directory = staged_open('board-take-ebb4ee6201000001')
  } finally {
    process.env.TMPDIR = came
  }
  expect(directory).toContain('/.spool')
  const date_ms = 1_700_000_000_000
  const files = new Files(() => date_ms, 501)
  const findings: { key: string }[] = []
  const answer = (ok: boolean, status: number, json: unknown) => ({
    ok, status, json, text: json === null ? '' : JSON.stringify(json),
    headers: new Headers(), bytes: new Uint8Array(), error: null,
  })
  const world = {
    mac: { files, date_ms: () => date_ms },
    place: { data: '/Users/ada/.tldraw-sync/data' },
    clock: {
      elapsed_ms: () => 0,
      date_ms: () => date_ms,
      after: (_ms: number, _owner: unknown, run: () => void) => {
        queueMicrotask(run)
        return null
      },
    },
    packs: { command: { text: '' } },
    stage: {
      async ask(address: string) {
        if (address === '/api/sessions') return answer(true, 200, { sessions: [] })
        if (address === '/api/latest') return answer(true, 200, {})
        return answer(false, 404, null)
      },
    },
    asked: [] as unknown[],
    kinds: { look: () => {} },
    marks: { in: () => [] },
    release: () => '1.0.0',
    work_goes_on: [] as (() => boolean)[],
    server: null,
    step: 0,
    serving: () => true,
    finding: (_check: string, key: string) => findings.push({ key }),
  } as unknown as Parameters<typeof nothing_changes>[0]
  await nothing_changes(world, 'whiteboard-edit', 'yink whiteboard-edit --json', async () => {
    files.make_file(path.join(directory, 'phrase-3.webm'), new Uint8Array([1, 2, 3]), 0o600, 501)
    return true
  })
  expect(findings).toEqual([])
  await nothing_changes(world, 'whiteboard-edit', 'yink whiteboard-edit --json', async () => {
    files.make_file('/private/tmp/ada/native/scene-1-1.json', new Uint8Array([1, 2, 3]), 0o600, 501)
    return true
  })
  expect(findings.map(({ key }) => key))
    .toContain('refused, and files changed: whiteboard-edit')
})

test('tidying the default board leaves hex folders in a sessions TMPDIR alone', async () => {
  const { outputs_prune, outputs_kept_ms } = await import('./native_commands')
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-sessions-tmp-')))
  directories.push(base)
  const tmp = path.join(base, 'sessions')
  const native = path.join(tmp, 'tldraw-sync', 'native')
  fs.mkdirSync(native, { recursive: true })
  const foreign = path.join(tmp, 'aacb8acda6000014')
  fs.mkdirSync(foreign, { recursive: true })
  fs.writeFileSync(path.join(foreign, 'notes.txt'), 'theirs')
  const now = Date.now()
  const old_seconds = (now - outputs_kept_ms - 60_000) / 1000
  fs.utimesSync(path.join(foreign, 'notes.txt'), old_seconds, old_seconds)
  fs.utimesSync(foreign, old_seconds, old_seconds)
  const written = path.join(native, `bundle-1-${now}.png`)
  fs.writeFileSync(written, 'png')
  outputs_prune(written, now, null)
  expect(fs.existsSync(foreign)).toBe(true)
  expect(fs.existsSync(path.join(tmp, '.pruned'))).toBe(false)
  expect(fs.existsSync(path.join(tmp, '.clock'))).toBe(false)
})

test('an idle board sweep keeps a scene when another command recreates the board', async () => {
  const { spyOn } = await import('bun:test')
  const { folder_held, text_write } = await import('./context_files')
  const { outputs_kept_ms, outputs_prune } = await import('./native_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-recreate-')))
  directories.push(root)
  const sessions = path.join(root, 'sessions')
  const idle = 'acc4ecca1f00000c'
  const idle_native = path.join(sessions, idle, 'native')
  const busy_native = path.join(sessions, '6a4e7f0b7700000e', 'native')
  fs.mkdirSync(idle_native, { recursive: true })
  fs.mkdirSync(busy_native, { recursive: true })
  const now = Date.now()
  const old_s = (now - outputs_kept_ms - 60_000) / 1000
  for (const at of [idle_native, path.dirname(idle_native)]) fs.utimesSync(at, old_s, old_s)
  const written = path.join(busy_native, `scene-1-${now}.json`)
  fs.writeFileSync(written, '{}')
  const fd = fs.openSync(idle_native, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY)
  const held = folder_held(fd, idle_native)
  const name = `scene-2-${now + 1}.json`
  const concurrent = path.join(idle_native, name)
  const real_rename = fs.renameSync
  const real_rmdir = fs.rmdirSync
  let fired = false
  const write = () => {
    text_write(path.join(held, '.use-test'), '')
    text_write(path.join(held, name), '{"recreated":true}\n')
  }
  const rename = spyOn(fs, 'renameSync').mockImplementation(((
    from: Parameters<typeof fs.renameSync>[0],
    to: Parameters<typeof fs.renameSync>[1],
  ) => {
    if (!fired && String(from).endsWith(`${path.sep}${idle}`)) {
      fired = true
      write()
      const moved = real_rename(from, to)
      fs.mkdirSync(path.join(sessions, idle))
      return moved
    }
    return real_rename(from, to)
  }) as typeof fs.renameSync)
  const rmdir = spyOn(fs, 'rmdirSync').mockImplementation(((
    ...args: Parameters<typeof fs.rmdirSync>
  ) => {
    if (!fired && String(args[0]).endsWith(`${path.sep}native`)) {
      fired = true
      write()
    }
    return real_rmdir(...args)
  }) as typeof fs.rmdirSync)
  try {
    outputs_prune(written, now, null)
    expect(fired).toBe(true)
    expect(fs.existsSync(concurrent)).toBe(true)
  } finally {
    rmdir.mockRestore()
    rename.mockRestore()
    fs.closeSync(fd)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pruning sweeps dead clock and marker working copies and keeps live ones', async () => {
  const { outputs_prune } = await import('./native_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-orphans-')))
  const sessions = path.join(root, 'sessions')
  const native = path.join(sessions, '0123456789abcdef', 'native')
  const written = path.join(native, 'scene-1-1.json')
  const clock = path.join(sessions, '.clock')
  const marker = path.join(sessions, '.pruned')
  let dead = 999_999
  while (dead > 0) {
    try {
      process.kill(dead, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') break
    }
    dead -= 1
  }
  const clock_orphan = `${clock}.${dead}.tmp`
  const clock_live = `${clock}.${process.pid}.tmp`
  const marker_orphan = `${marker}.${dead}.tmp`
  const marker_live = `${marker}.${process.pid}.tmp`
  try {
    fs.mkdirSync(native, { recursive: true, mode: 0o700 })
    fs.writeFileSync(written, '{}', { mode: 0o600 })
    fs.writeFileSync(clock, JSON.stringify({ wall_ms: 0, up_ms: 0 }), { mode: 0o600 })
    fs.writeFileSync(clock_orphan, '{}', { mode: 0o600 })
    fs.writeFileSync(clock_live, '{}', { mode: 0o600 })
    fs.writeFileSync(marker, '', { mode: 0o600 })
    fs.writeFileSync(marker_orphan, '{}', { mode: 0o600 })
    fs.writeFileSync(marker_live, '{}', { mode: 0o600 })
    outputs_prune(written, Date.now(), null)
    expect(fs.existsSync(clock_orphan)).toBe(false)
    expect(fs.existsSync(clock_live)).toBe(true)
    expect(fs.existsSync(marker_orphan)).toBe(false)
    expect(fs.existsSync(marker_live)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a scene save to a long but legal new file name succeeds', async () => {
  const http = await import('node:http')
  const { native_scene } = await import('./native_commands')
  const { native_route_scene } = await import('../shared/native_scene')
  const { whiteboard_path } = await import('../shared/whiteboard')
  const session = '0123456789abcdef'
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === `${whiteboard_path}${native_route_scene}`) {
      res.end(JSON.stringify({
        session, base_sequence: 1, records: [], hashes: {}, view_controls: null,
      }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-long-'))
  directories.push(base)
  try {
    const out = path.join(base, `${'a'.repeat(249)}.json`)
    const saved = await native_scene(port, { session, owner: 'm-1', token: 'a'.repeat(64) }, {
      port: null, no_open: true, out, file: null, session: null, name: null, terminal: false,
    })
    expect(saved).toMatchObject({ kind: 'success', code: 'scene_read' })
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toMatchObject({ session, base_sequence: 1 })
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
