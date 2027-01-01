import { start_instructions, visual_instructions } from './visual_lesson'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { primer, primer_chars_max } from './agent_primer'
import { feature_names, features, features_file_bytes_max } from '../shared/features'
import { command_refusal, features_shown } from './feature_commands'
import { feature_is_on, feature_switch, features_file, features_switched } from './features_kept'

let home = ''

beforeEach(() => {
  home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'features-')), 'home')
})

afterEach(() => {
  fs.rmSync(path.dirname(home), { recursive: true })
})

const lesson = [...visual_instructions(true), ...start_instructions].join(' ').length

test('agents learn sketches by default and a local switch can still hide them', () => {
  expect(features_switched(home)).toEqual({})
  const text = primer('a', home)
  expect(text).toContain('meta.sketch')
  expect(text.length - 1 - lesson).toBeLessThanOrEqual(primer_chars_max)
  feature_switch(home, 'sketches', false)
  expect(primer('a', home)).not.toContain('meta.sketch')
  feature_switch(home, 'sketches', true)
  expect(primer('a', home)).toBe(text)
})

test('agents ask for a thumb by default and a local switch can still stop it', () => {
  expect(primer('a', home)).toContain('Ask {ask}')
  feature_switch(home, 'chat_builds', false)
  expect(primer('a', home)).toContain('Asks:')
  feature_switch(home, 'yes_thumbs', false)
  expect(primer('a', home)).not.toContain('Asks:')
  feature_switch(home, 'chat_builds', true)
  expect(primer('a', home)).not.toContain('Ask {ask}')
})

test('agents are told of visuals only where the chat draws them', () => {
  expect(primer('a', home)).toContain('```visual')
  feature_switch(home, 'chat_visuals', false)
  expect(primer('a', home)).not.toContain('```visual')
})

test('agents are taught to build by default and a local switch can still stop it', () => {
  expect(primer('a', home)).toContain('Send {ask,says')
  expect(primer('a', home)).not.toContain('"Asks:"')
  feature_switch(home, 'chat_builds', false)
  expect(primer('a', home)).not.toContain('Send {ask,says')
  feature_switch(home, 'chat_builds', true)
  feature_switch(home, 'chat_visuals', false)
  expect(primer('a', home)).not.toContain('Send {ask,says')
})

test('agents are taught to offer an agent elsewhere only where the chat can show the offer', () => {
  expect(primer('a', home)).toContain('Start {board,title')
  feature_switch(home, 'starts', false)
  expect(primer('a', home)).not.toContain('Start {board,title')
  feature_switch(home, 'starts', true)
  feature_switch(home, 'chat_builds', false)
  expect(primer('a', home)).not.toContain('Start {board,title')
})

test('no file is no switch; a switch is kept, read back, and leaves the others alone', () => {
  expect(features_switched(home)).toEqual({})
  expect(features_switched(null)).toEqual({})
  expect(feature_is_on('workflows', home)).toBe(features.workflows.on)

  expect(feature_switch(home, 'workflows', false)).toBe(false)
  expect(features_switched(home)).toEqual({ workflows: false })
  expect(feature_is_on('workflows', home)).toBe(false)
  expect(feature_is_on('workflows', null)).toBe(features.workflows.on)

  expect(feature_switch(home, 'workflows', true)).toBe(true)
  expect(JSON.parse(fs.readFileSync(features_file(home), 'utf8'))).toEqual({ workflows: true })
})

test('a damaged or overlong switch file switches nothing', () => {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(features_file(home), '{"workflows": fal')
  expect(features_switched(home)).toEqual({})

  fs.writeFileSync(features_file(home), `{"workflows":false,"pad":"${'x'.repeat(8192)}"}`)
  expect(features_switched(home)).toEqual({})
  expect(feature_is_on('workflows', home)).toBe(features.workflows.on)

  const exact = JSON.stringify({ workflows: false }).padEnd(features_file_bytes_max)
  fs.writeFileSync(features_file(home), exact)
  expect(features_switched(home)).toEqual({ workflows: false })

  fs.writeFileSync(features_file(home), `${exact} `)
  expect(features_switched(home)).toEqual({})
  fs.writeFileSync(features_file(home), `${exact}x`)
  expect(features_switched(home)).toEqual({})
})

test('every command of a feature switched off is refused, and none of any other', () => {
  for (const name of feature_names) {
    for (const command of features[name].commands) {
      feature_switch(home, name, true)
      expect(command_refusal(command, home)).toBeNull()

      feature_switch(home, name, false)
      const refused = command_refusal(command, home)
      expect(refused).toMatchObject({ kind: 'failure', code: 'feature_off' })
      expect(JSON.stringify(refused)).toContain(`yink feature-on --name ${name}`)
    }
  }

  expect(command_refusal('session-list', home)).toBeNull()
  expect(command_refusal('feature-on', home)).toBeNull()
})

test('the list shows each feature, whose say it is, and one past its day as overdue', () => {
  expect(features_shown(home, '2026-12-11')).toEqual(
    feature_names.map((name) => ({
      name,
      on: features[name].on,
      switched: null,
      decide_by: features[name].decide_by,
      overdue: false,
    })),
  )
  feature_switch(home, 'workflows', false)
  const late = features_shown(home, '2999-01-01').find((one) => one.name === 'workflows')
  expect(late).toMatchObject({ on: false, switched: false, overdue: true })
})

test('the switches are read from their own file, never a link in its place', () => {
  fs.mkdirSync(home)
  const outside = path.join(path.dirname(home), 'outside.json')
  fs.writeFileSync(outside, JSON.stringify({ workflows: false }, null, 2) + '\n', { mode: 0o600 })

  fs.symlinkSync(outside, features_file(home))
  expect(features_switched(home)).toEqual({})
  expect(feature_is_on('workflows', home)).toBe(features.workflows.on)

  fs.unlinkSync(features_file(home))
  fs.linkSync(outside, features_file(home))
  expect(features_switched(home)).toEqual({})

  fs.unlinkSync(features_file(home))
  fs.copyFileSync(outside, features_file(home))
  expect(features_switched(home)).toEqual({ workflows: false })
  expect(feature_is_on('workflows', home)).toBe(false)
  expect(feature_switch(home, 'workflows', true)).toBe(true)
})

function dead_pid(): number {
  for (let pid = 999_000; pid < 1_000_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') return pid
    }
  }
  throw new Error('no dead process id was found to name an orphaned working copy')
}

test('stale temporary switch files are swept when read or written', () => {
  fs.mkdirSync(home, { recursive: true })
  const read_orphan = `${features_file(home)}.${dead_pid()}.tmp`
  fs.writeFileSync(read_orphan, '{"workflows":false}', { mode: 0o600 })
  expect(features_switched(home)).toEqual({})
  expect(fs.existsSync(read_orphan)).toBe(false)

  const write_orphan = `${features_file(home)}.${dead_pid()}.tmp`
  fs.writeFileSync(write_orphan, 'x', { mode: 0o600 })
  expect(feature_switch(home, 'workflows', true)).toBe(true)
  expect(fs.existsSync(write_orphan)).toBe(false)
})

import { spyOn } from 'bun:test'

test('an unreadable switch file is not rewritten with only the requested switch', () => {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(
    features_file(home),
    JSON.stringify({ workflows: false, multiplayer: false }, null, 2) + '\n',
    { mode: 0o600 },
  )
  const file = fs.statSync(features_file(home))
  let fail_read = false
  const real_read = fs.readSync
  const read = spyOn(fs, 'readSync').mockImplementation(((...args: unknown[]) => {
    try {
      const held = fs.fstatSync(args[0] as number)
      if (fail_read && held.dev === file.dev && held.ino === file.ino) {
        fail_read = false
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EIO') throw error
    }
    return (real_read as (...args: unknown[]) => unknown)(...args)
  }) as typeof fs.readSync)

  try {
    fail_read = true
    expect(() => feature_switch(home, 'gifs', false)).toThrow()
    expect(features_switched(home)).toEqual({ workflows: false, multiplayer: false })
  } finally {
    read.mockRestore()
  }
})

import { answers_shown, directives, start_capability } from './whiteboard_directives'

test('a close failure on the switch file does not throw out of a read', () => {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(features_file(home), JSON.stringify({ workflows: false }), { mode: 0o600 })
  const file = fs.statSync(features_file(home))
  const real_close = fs.closeSync
  const close = spyOn(fs, 'closeSync').mockImplementation(((...args: unknown[]) => {
    const fd = args[0] as number
    let held: fs.Stats | null = null
    try {
      held = fs.fstatSync(fd)
    } catch {}
    if (held !== null && held.dev === file.dev && held.ino === file.ino) {
      throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
    }
    return (real_close as (...call: unknown[]) => void)(fd)
  }) as typeof fs.closeSync)
  let read: unknown
  try {
    try {
      read = features_switched(home)
    } catch (error) {
      read = error
    }
  } finally {
    close.mockRestore()
  }
  expect(read).toEqual({ workflows: false })
})

test('starts are still taught while yes thumbs are off', () => {
  expect(primer('a', home)).toContain('Start {board,title')
  feature_switch(home, 'yes_thumbs', false)
  expect(primer('a', home)).toContain('Start {board,title')
  const outcome = directives('b', answers_shown(home))
  expect(outcome.kind).toBe('success')
  const capabilities = (outcome.data as { capabilities: { name: string }[] }).capabilities
  expect(capabilities.map(({ name }) => name)).toContain(start_capability)
})

test('an expired switch working copy is swept even when its pid is live', () => {
  fs.mkdirSync(home, { recursive: true })
  const expired = `${features_file(home)}.${process.pid}.tmp`
  fs.writeFileSync(expired, '{"workflows":false}', { mode: 0o600 })
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  fs.utimesSync(expired, old, old)
  expect(features_switched(home)).toEqual({})
  expect(fs.existsSync(expired)).toBe(false)
})

test('two switches made at once both stay switched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'features-race-'))
  const home_dir = path.join(root, 'home')
  const module_url = new URL('./features_kept.ts', import.meta.url).href
  const child_file = path.join(root, 'child.ts')
  fs.writeFileSync(child_file, [
    "import fs from 'node:fs'",
    `import { feature_switch } from ${JSON.stringify(module_url)}`,
    `const home = ${JSON.stringify(home_dir)}`,
    'const original = fs.renameSync',
    'let held = false',
    'fs.renameSync = ((from, to) => {',
    "  if (!held && String(to) === home + '/features.json') {",
    '    held = true',
    "    process.stdout.write('ready\\n')",
    '    fs.readFileSync(0)',
    '  }',
    '  return original(from, to)',
    '})',
    "const on = feature_switch(home, 'workflows', false)",
    "process.stdout.write('child ' + String(on) + '\\n')",
  ].join('\n'))
  const child = Bun.spawn([process.execPath, child_file], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  try {
    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    let out = ''
    while (!out.includes('ready\n')) {
      const part = await reader.read()
      if (part.done) break
      out += decoder.decode(part.value, { stream: true })
    }
    expect(out).toContain('ready\n')
    expect(feature_switch(home_dir, 'gifs', false)).toBe(false)
    child.stdin.end()
    expect(await child.exited).toBe(0)
    expect(features_switched(home_dir)).toEqual({ workflows: false, gifs: false })
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL')
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 20_000)
