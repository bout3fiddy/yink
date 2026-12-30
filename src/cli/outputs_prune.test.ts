import { expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { Options } from './commands'
import {
  agent_log_kept_ms,
  native_scene,
  outputs_kept_ms,
  outputs_prune,
  render_kept_ms,
  scene_kept_ms,
} from './native_commands'

test('a scene read leaves recent scenes and the newest, and boards idle for days go', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-prune-')))
  const sessions = path.join(root, 'sessions')
  const native = path.join(sessions, 'acc4ecca1f00000c', 'native')
  const idle = path.join(sessions, 'aacb8acda6000014')
  const recent = path.join(sessions, '6a4e7f0b7700000e')
  fs.mkdirSync(native, { recursive: true })
  fs.mkdirSync(path.join(idle, 'native'), { recursive: true })
  fs.mkdirSync(recent, { recursive: true })
  const now = Date.now()
  const aged = (file: string, ms: number) => {
    const at_s = (now - ms) / 1000
    fs.utimesSync(file, at_s, at_s)
  }
  const file = (name: string, ms: number) => {
    const at = path.join(native, name)
    fs.writeFileSync(at, '{}')
    aged(at, ms)
    return at
  }
  const old = file('scene-1-1.json', scene_kept_ms + 60_000)
  const fresh = file('scene-2-2.json', 60_000)
  const written = file('scene-3-3.json', 0)
  const other = file('edit.json', scene_kept_ms * 4)
  fs.writeFileSync(path.join(idle, 'drawing.png'), '')
  aged(path.join(idle, 'drawing.png'), outputs_kept_ms + 60_000)
  aged(path.join(idle, 'native'), outputs_kept_ms + 60_000)
  aged(idle, outputs_kept_ms + 60_000)
  fs.writeFileSync(path.join(recent, 'drawing.png'), '')
  aged(recent, outputs_kept_ms + 60_000)

  outputs_prune(written, now, null)
  expect([old, fresh, written, other].map((at) => fs.existsSync(at))).toEqual([
    false,
    true,
    true,
    true,
  ])
  expect(fs.existsSync(idle)).toBe(false)
  expect(fs.existsSync(recent)).toBe(true)

  fs.mkdirSync(idle)
  aged(idle, outputs_kept_ms + 60_000)
  outputs_prune(written, now, null)
  expect(fs.existsSync(idle)).toBe(true)
})

test('rendered pictures go a day after, and agent logs a week after their host has ended', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-prune-')))
  const sessions = path.join(root, 'sessions')
  const native = path.join(sessions, 'acc4ecca1f00000c', 'native')
  const other = path.join(sessions, '6a4e7f0b7700000e', 'native')
  const agents = path.join(root, 'agents')

  for (const directory of [native, other, agents]) fs.mkdirSync(directory, { recursive: true })

  const now = Date.now()
  const file = (directory: string, name: string, ms: number) => {
    const at = path.join(directory, name)
    fs.writeFileSync(at, '')
    const at_s = (now - ms) / 1000
    fs.utimesSync(at, at_s, at_s)
    return at
  }
  const ended = Bun.spawnSync(['true']).pid
  const kept = [
    file(native, 'render-2-1.png', render_kept_ms - 60_000),
    file(other, 'render-2-1.png', render_kept_ms - 60_000),
    file(native, 'render-2-1.png.1.partial', render_kept_ms - 60_000),
    file(native, 'bundle-2-1.png', render_kept_ms - 60_000),
    file(other, 'bundle-2-1.png', render_kept_ms - 60_000),
    file(native, 'bundle-2-1.png.1.partial', render_kept_ms - 60_000),
    file(other, 'bundle-2-1.png.1.partial', render_kept_ms - 60_000),
    file(native, 'scene-2-2.json.1.tmp', scene_kept_ms - 60_000),
    file(agents, `acc4ecca1f00000c-${process.pid}.log`, agent_log_kept_ms + 60_000),
    file(agents, `acc4ecca1f00000c-${ended}0.log`, agent_log_kept_ms - 60_000),
    file(agents, 'acc4ecca1f00000c-0123.binding', agent_log_kept_ms + 60_000),
  ]
  const gone = [
    file(native, 'render-1-1.png', render_kept_ms + 60_000),
    file(other, 'render-1-1.png', render_kept_ms + 60_000),
    file(native, 'render-1-1.png.1.partial', render_kept_ms + 60_000),
    file(native, 'bundle-1-1.png', render_kept_ms + 60_000),
    file(other, 'bundle-1-1.png', render_kept_ms + 60_000),
    file(native, 'bundle-1-1.png.1.partial', render_kept_ms + 60_000),
    file(other, 'bundle-1-1.png.1.partial', render_kept_ms + 60_000),
    file(native, 'scene-1-1.json.1.tmp', scene_kept_ms + 60_000),
    file(other, 'scene-1-1.json.1.tmp', scene_kept_ms + 60_000),
    file(agents, `acc4ecca1f00000c-${ended}.log`, agent_log_kept_ms + 60_000),
  ]
  const written = file(native, 'scene-3-3.json', 0)

  try {
    outputs_prune(written, now, agents)
    expect(kept.map((at) => fs.existsSync(at))).toEqual(kept.map(() => true))
    expect(gone.map((at) => fs.existsSync(at))).toEqual(gone.map(() => false))
    expect(fs.existsSync(written)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a non-scene output prunes expired older scenes while keeping the newest', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-scenes-')))
  const native = path.join(root, 'sessions', 'acc4ecca1f00000c', 'native')
  const other = path.join(root, 'sessions', '6a4e7f0b7700000e', 'native')
  for (const directory of [native, other]) fs.mkdirSync(directory, { recursive: true })
  const now = Date.now()
  const file = (directory: string, name: string, ms: number) => {
    const at = path.join(directory, name)
    fs.writeFileSync(at, '{}')
    const at_s = (now - ms) / 1000
    fs.utimesSync(at, at_s, at_s)
    return at
  }
  const expired = file(native, 'scene-1-1.json', scene_kept_ms + 120_000)
  const newest = file(native, 'scene-2-2.json', scene_kept_ms + 60_000)
  const other_expired = file(other, 'scene-1-1.json', scene_kept_ms + 120_000)
  const other_newest = file(other, 'scene-2-2.json', scene_kept_ms + 60_000)

  try {
    outputs_prune(path.join(native, 'bundle-2-2.png'), now, null)
    expect([expired, newest, other_expired, other_newest].map((at) => fs.existsSync(at))).toEqual([
      false,
      true,
      false,
      true,
    ])
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test.each(['6a4e7f0b7700000e', '6a4e7f0b7700000e/native'])('cleanup never follows %s', (link) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-link-'))
  const native = path.join(root, 'sessions', 'acc4ecca1f00000c', 'native')
  const place = path.join(root, 'sessions', link)
  const elsewhere = path.join(root, 'elsewhere')
  const picture = path.join(elsewhere, link.endsWith('native') ? '' : 'native', 'render-1-1.png')
  for (const at of [native, path.dirname(picture), path.dirname(place)]) {
    fs.mkdirSync(at, { recursive: true })
  }
  const written = path.join(native, 'scene-3-3.json')
  for (const file of [written, picture]) fs.writeFileSync(file, '')
  const now_ms = Date.now()
  fs.utimesSync(picture, new Date(0), new Date(now_ms - render_kept_ms - 60_000))
  fs.symlinkSync(elsewhere, place)
  try {
    outputs_prune(written, now_ms, null)
    expect(fs.existsSync(picture)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test.each(['agents', 'parent', 'swapped'])(
  'cleanup never follows a linked or swapped agents folder: %s',
  (way) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-link-'))
    const native = path.join(root, 'sessions', 'acc4ecca1f00000c', 'native')
    const data = path.join(root, 'data')
    const agents = path.join(data, 'agents')
    const outside = path.join(root, 'outside')
    const victim_dir = way === 'parent' ? path.join(outside, 'agents') : outside
    const ended = Bun.spawnSync(['true']).pid
    const log_name = `acc4ecca1f00000c-${ended}.log`
    const now = Date.now()
    const old_s = (now - agent_log_kept_ms - 60_000) / 1000
    fs.mkdirSync(native, { recursive: true })
    fs.mkdirSync(victim_dir, { recursive: true })
    const victim = path.join(victim_dir, log_name)
    fs.writeFileSync(victim, 'theirs')
    fs.utimesSync(victim, old_s, old_s)
    const written = path.join(native, 'scene-3-3.json')
    fs.writeFileSync(written, '{}')

    if (way === 'parent') {
      fs.symlinkSync(outside, data)
    } else if (way === 'agents') {
      fs.mkdirSync(data, { recursive: true })
      fs.symlinkSync(outside, agents)
    } else {
      fs.mkdirSync(agents, { recursive: true })
      const ours = path.join(agents, log_name)
      fs.writeFileSync(ours, 'ours')
      fs.utimesSync(ours, old_s, old_s)
      fs.symlinkSync(victim, path.join(agents, `6a4e7f0b7700000e-${ended}.log`))
    }

    const read = fs.readdirSync
    let swapped = false
    const swap = spyOn(fs, 'readdirSync').mockImplementation(((...args) => {
      const entries = (read as (...a: unknown[]) => string[])(...args)
      if (way === 'swapped' && !swapped && entries.includes(log_name)) {
        swapped = true
        fs.renameSync(agents, path.join(data, 'agents-away'))
        fs.symlinkSync(outside, agents)
      }
      return entries
    }) as typeof fs.readdirSync)

    try {
      outputs_prune(written, now, agents)
      swap.mockRestore()
      expect(fs.existsSync(victim)).toBe(true)
      if (way === 'swapped') {
        const link = path.join(data, 'agents-away', `6a4e7f0b7700000e-${ended}.log`)
        expect(fs.lstatSync(agents).isSymbolicLink()).toBe(true)
        expect(fs.existsSync(path.join(data, 'agents-away', log_name))).toBe(false)
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
      }
    } finally {
      swap.mockRestore()
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

test.each(['native', 'board', 'swapped'])('cleanup beside a scene removes nothing: %s', (way) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-link-'))
  const board = path.join(root, 'sessions', 'acc4ecca1f00000c')
  const native = path.join(board, 'native')
  const elsewhere = path.join(root, 'elsewhere', 'native')
  const link = () =>
    way === 'board'
      ? fs.symlinkSync(path.dirname(elsewhere), board)
      : fs.symlinkSync(elsewhere, native)
  fs.mkdirSync(elsewhere, { recursive: true })
  fs.mkdirSync(way === 'swapped' ? native : way === 'native' ? board : path.dirname(board), {
    recursive: true,
  })
  const names = ['render-1-1.png', 'scene-1-1.json', 'scene-3-3.json']
  for (const name of names) fs.writeFileSync(path.join(elsewhere, name), '')
  for (const name of names.slice(0, 2)) fs.utimesSync(path.join(elsewhere, name), 0, 0)
  const read = fs.readdirSync
  const swap = spyOn(fs, 'readdirSync')
  if (way !== 'swapped') link()
  else {
    swap.mockImplementationOnce(((at: string) => {
      fs.renameSync(native, `${native} away`)
      link()
      return read(at)
    }) as typeof fs.readdirSync)
  }
  try {
    outputs_prune(path.join(native, 'scene-3-3.json'), Date.now(), null)
    swap.mockRestore()
    expect(fs.lstatSync(way === 'board' ? board : native).isSymbolicLink()).toBe(true)
    expect(fs.readdirSync(elsewhere).sort()).toEqual(names)
  } finally {
    swap.mockRestore()
    fs.rmSync(root, { recursive: true })
  }
})

test.each(['sessions', 'before-open', 'after-open'])(
  'cleanup never follows a linked or swapped sessions folder: %s',
  (way) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-sessions-'))
    const sessions = path.join(root, 'sessions')
    const board = path.join(sessions, 'acc4ecca1f00000c')
    const native = path.join(board, 'native')
    const outside = path.join(root, 'outside')
    const victim_dir = path.join(outside, 'acc4ecca1f00000c', 'native')
    const now = Date.now()
    const old = (now - render_kept_ms - 60_000) / 1000
    fs.mkdirSync(victim_dir, { recursive: true })
    const victim = path.join(victim_dir, 'render-1-1.png')
    fs.writeFileSync(victim, 'theirs')
    fs.utimesSync(victim, old, old)
    if (way === 'sessions') {
      fs.symlinkSync(outside, sessions)
    } else {
      fs.mkdirSync(native, { recursive: true })
      fs.writeFileSync(path.join(native, 'scene-3-3.json'), '{}')
    }

    const open = fs.openSync
    let swapped = false
    const swap = spyOn(fs, 'openSync').mockImplementation(((...args) => {
      const target = String(args[0])
      const hit =
        way === 'before-open'
          ? path.basename(target) === 'sessions' || target === board
          : way === 'after-open' && path.basename(target) === 'acc4ecca1f00000c'
      if (!swapped && hit) {
        swapped = true
        fs.renameSync(sessions, path.join(root, 'sessions-away'))
        fs.symlinkSync(outside, sessions)
      }
      return open(...args)
    }) as typeof fs.openSync)

    try {
      outputs_prune(path.join(native, 'scene-3-3.json'), now, null)
      swap.mockRestore()
      expect(fs.lstatSync(sessions).isSymbolicLink()).toBe(true)
      expect(fs.readFileSync(victim, 'utf8')).toBe('theirs')
      expect(fs.existsSync(path.join(outside, '.pruned'))).toBe(false)
    } finally {
      swap.mockRestore()
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

test('native_scene never writes through a temporary or ancestor link', async () => {
  const session = '0123456789abcdef'
  const now = 1_700_000_000_000
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === `${whiteboard_path}native/scene`) {
      res.end(
        JSON.stringify({ session, base_sequence: 19, records: [], hashes: {}, view_controls: {} }),
      )
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const binding: Binding = { session, owner: 'm-1', token: 'tok-1' }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-links-'))
  const root = path.join(base, 'tldraw-sync')
  const sessions = path.join(root, 'sessions')
  const native = path.join(sessions, session, 'native')
  const outside = path.join(base, 'outside')
  const victim = path.join(outside, 'victim.json')
  const old_data = process.env.BOARD_DATA_DIR
  const clock = spyOn(Date, 'now').mockReturnValue(now)

  try {
    process.env.BOARD_DATA_DIR = path.join(base, 'data')
    fs.mkdirSync(native, { recursive: true })
    fs.mkdirSync(outside)
    fs.writeFileSync(victim, 'private')
    const file = path.join(native, `scene-19-${now}.json`)
    fs.symlinkSync(victim, `${file}.${process.pid}.tmp`)

    const read = await native_scene(port, binding, { out: null } as Options, root)
    expect(read).toMatchObject({ kind: 'success', code: 'scene_read' })
    expect(fs.readFileSync(victim, 'utf8')).toBe('private')
    fs.rmSync(victim)

    fs.rmSync(native, { recursive: true })
    fs.symlinkSync(outside, native)
    await expect(native_scene(port, binding, { out: null } as Options, root)).rejects.toThrow(
      'is a link',
    )
    expect(fs.readdirSync(outside)).toEqual([])
    fs.unlinkSync(native)

    fs.rmSync(sessions, { recursive: true })
    fs.symlinkSync(outside, sessions)
    await expect(native_scene(port, binding, { out: null } as Options, root)).rejects.toThrow(
      'is a link',
    )
    expect(fs.readdirSync(outside)).toEqual([])
  } finally {
    clock.mockRestore()
    if (old_data === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = old_data
    server.close()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('an idle board sweep keeps a scene written while it deletes', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-race-')))
  const sessions = path.join(root, 'sessions')
  const idle_board = 'acc4ecca1f00000c'
  const busy_board = '6a4e7f0b7700000e'
  const idle_native = path.join(sessions, idle_board, 'native')
  const busy_native = path.join(sessions, busy_board, 'native')
  fs.mkdirSync(idle_native, { recursive: true })
  fs.mkdirSync(busy_native, { recursive: true })
  const now = Date.now()
  const old_s = (now - outputs_kept_ms - 60_000) / 1000
  for (const at of [idle_native, path.dirname(idle_native)]) fs.utimesSync(at, old_s, old_s)
  const written = path.join(busy_native, `scene-1-${now}.json`)
  fs.writeFileSync(written, '{}')
  const real_rm = fs.rmSync
  let concurrent: string | null = null
  const spy = spyOn(fs, 'rmSync').mockImplementation(((
    target: Parameters<typeof fs.rmSync>[0],
    options: Parameters<typeof fs.rmSync>[1],
  ) => {
    if (String(target).endsWith(idle_board)) {
      const name = `scene-2-${now + 1}.json`
      fs.mkdirSync(idle_native, { recursive: true })
      fs.writeFileSync(path.join(idle_native, name), '{"concurrent":true}\n')
      concurrent = path.join(idle_native, name)
    }
    return real_rm(target, options)
  }) as typeof fs.rmSync)
  try {
    outputs_prune(written, now, null)
    expect(concurrent).not.toBeNull()
    expect(fs.existsSync(concurrent!)).toBe(true)
  } finally {
    spy.mockRestore()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an idle board sweep keeps a scene written through its held directory', async () => {
  const { folder_held, text_write } = await import('./context_files')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-held-')))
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
  let concurrent: string | null = null
  const real_rmdir = fs.rmdirSync
  const spy = spyOn(fs, 'rmdirSync').mockImplementation(((
    ...args: Parameters<typeof fs.rmdirSync>
  ) => {
    if (String(args[0]).endsWith(`${path.sep}native`)) {
      text_write(path.join(held, name), '{"concurrent":true}\n')
      concurrent = path.join(idle_native, name)
    }
    return real_rmdir(...args)
  }) as typeof fs.rmdirSync)
  try {
    outputs_prune(written, now, null)
    expect(concurrent).not.toBeNull()
    expect(fs.existsSync(concurrent!)).toBe(true)
  } finally {
    spy.mockRestore()
    fs.closeSync(fd)
    fs.rmSync(root, { recursive: true, force: true })
  }
})
