import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import package_json from '../../package.json'
import { folder_ensure, folder_find } from '../cli/board_context'
import { voice_config_path } from '../cli/install_voice'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import {
  agents_config_path,
  agents_permissions_set,
  agents_read,
  prompt_config_path,
} from './agents_config'
import { BoardRegistry } from './board_registry'
import { HomeFile } from './home_file'
import { server_start, static_files_load } from './http'
import { Devices } from './devices'
import { agents_serve } from './http_agents'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-settings-'))
const config = path.join(directory, 'config')
const home = path.join(directory, 'home')
const statics = path.join(directory, 'static')
const config_before = process.env.XDG_CONFIG_HOME
const machine_key = '01'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}` }
const key_good = 'sk-good-0123456789abcdef'
const key_bad = 'sk-bad-0123456789abcdef'
const key_unasked = 'sk-unasked-0123456789abcdef'
const agents_text = [
  '# The agents you can start from a board.',
  '',
  '[Claude]',
  'start = "claude"',
  'permissions = "ask"   # or "auto", or "never-ask"',
  'folder = "~/Projects/thing"   # where it works',
  'model = "fable"',
  '',
  '# ChatGPT, on the plan.',
  '[ChatGPT]',
  'start = "codex"',
  'folder = "~"',
  '',
].join('\n')
let registry: BoardRegistry
let store: HomeFile
let server: Awaited<ReturnType<typeof server_start>>
let origin: string
let checks: string[] = []
let handshake: string | null = null

beforeAll(() => {
  fs.mkdirSync(statics)
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(statics, 'index.html'), page)
  process.env.XDG_CONFIG_HOME = config
})

afterAll(() => {
  if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = config_before

  fs.rmSync(directory, { recursive: true })
})

beforeEach(async () => {
  fs.rmSync(config, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(path.join(config, 'tldraw-sync'), { recursive: true })
  fs.writeFileSync(agents_config_path(), agents_text)
  checks = []
  handshake = null
  settings_serve(home, async (hear, key) => {
    checks.push(hear)
    return key === key_good ? true : key === key_bad ? false : null
  })
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  store = HomeFile.open(fs.mkdtempSync(path.join(directory, 'data-')))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    handshake_origin: () => handshake,
    home_file: store,
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
  store.close()
  settings_serve(null)
})

const post = (pathname: string, body: unknown, asker: Record<string, string> = mac) =>
  fetch(`${origin}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...asker },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const json = async (response: Response) => (await response.json()) as Record<string, unknown>
const settings = async () => json(await fetch(`${origin}/api/settings`))
const refused = async (response: Response, status: number, code: string) => {
  expect(response.status).toBe(status)
  expect((await json(response)).code).toBe(code)
}

const prompt_post = (text: unknown) => post('/api/settings/prompt', { text })
const agent_post = (name: string, permissions: string) =>
  post('/api/settings/agent', { name, permissions })
const board_new = (name: string) => {
  const made = registry.create(name)

  if (made.kind !== 'created') throw new Error('the board was not made')

  return made.session.id
}

test('the config home under test is the temporary one', () => {
  expect(agents_config_path().startsWith(directory)).toBe(true)
  expect(prompt_config_path()).toBe(path.join(config, 'tldraw-sync', 'prompt.md'))
  expect(voice_config_path().startsWith(directory)).toBe(true)
})

test('settings read back the prompt, the agents, the voice, the link and the version', async () => {
  expect(await settings()).toEqual({
    prompt: '',
    agents: [
      { name: 'Claude', model: 'fable', permissions: 'ask', folder: '~/Projects/thing' },
      { name: 'ChatGPT', model: null, permissions: 'ask', folder: '~' },
    ],
    voice: { hear: null, keep: true },
    link: null,
    version: package_json.version,
  })
  handshake = 'https://abc.tldraw-sync.com'
  expect((await settings()).link).toBe('https://abc.tldraw-sync.com')
  expect((await fetch(`${origin}/api/settings`)).headers.get('cache-control')).toBe('no-store')
})

test('settings are read with GET and changed one at a time with POST', async () => {
  await refused(await post('/api/settings', {}), 405, 'method_not_allowed')
  await refused(await fetch(`${origin}/api/settings/prompt`), 405, 'method_not_allowed')
  await refused(await post('/api/settings/prompt', '[]'), 400, 'invalid_body')
  await refused(await post('/api/settings/prompt', '{'), 400, 'invalid_json')
})

test('a server given no home serves no settings', async () => {
  settings_serve(null)
  await refused(await fetch(`${origin}/api/settings`), 503, 'settings_unserved')
  await refused(await prompt_post('Hi'), 503, 'settings_unserved')
  expect(fs.existsSync(prompt_config_path())).toBe(false)
})

test('the prompt is kept in prompt.md, for this person only, and removed when empty', async () => {
  const text = 'Answer briefly.\n\tNever push to main.'
  const kept = await prompt_post(text)
  expect(await json(kept)).toEqual({ status: 'success', code: 'prompt_kept' })
  expect(fs.readFileSync(prompt_config_path(), 'utf8')).toBe(text)
  expect(fs.statSync(prompt_config_path()).mode & 0o777).toBe(0o600)
  expect((await settings()).prompt).toBe(text)
  expect(fs.readdirSync(path.dirname(prompt_config_path())).sort()).toEqual([
    'agents.toml',
    'prompt.md',
  ])

  expect((await prompt_post('')).status).toBe(200)
  expect(fs.existsSync(prompt_config_path())).toBe(false)
  expect((await settings()).prompt).toBe('')
})

test('a prompt is refused when too long, not plain, or not text', async () => {
  expect((await prompt_post('a'.repeat(8000))).status).toBe(200)
  const before = fs.readFileSync(prompt_config_path(), 'utf8')
  await refused(await prompt_post('a'.repeat(8001)), 413, 'text_too_long')

  const unplain = ['bell\x07', 'return\r\n', 'escape\x1b[0m', 'null\0', 'delete\x7f', '\ud800']

  for (const text of unplain) {
    await refused(await prompt_post(text), 400, 'text_not_plain')
  }

  await refused(await prompt_post(7), 400, 'invalid_text')
  await refused(await post('/api/settings/prompt', {}), 400, 'invalid_text')
  await refused(await prompt_post('a'.repeat(70_000)), 413, 'too_large')
  expect(fs.readFileSync(prompt_config_path(), 'utf8')).toBe(before)
})

test("an agent's permissions are set in agents.toml, every other line as it was", async () => {
  const kept = await agent_post('Claude', 'never-ask')
  expect(await json(kept)).toEqual({ status: 'success', code: 'agent_kept' })
  const text = fs.readFileSync(agents_config_path(), 'utf8')
  const said = 'permissions = "never-ask"   # or "ask", or "auto"'
  expect(text).toBe(agents_text.replace('permissions = "ask"   # or "auto", or "never-ask"', said))
  expect(text).toContain('# The agents you can start from a board.')
  expect(text).toContain('folder = "~/Projects/thing"   # where it works')
  expect(text).toContain('# ChatGPT, on the plan.')

  expect((await agent_post('ChatGPT', 'auto')).status).toBe(200)
  const lines = fs.readFileSync(agents_config_path(), 'utf8').split('\n')
  const added = 'permissions = "auto"   # or "ask", or "never-ask"'
  expect(lines.slice(-3)).toEqual(['folder = "~"', added, ''])
  const agents = (await settings()).agents as { name: string; permissions: string }[]
  expect(agents.map((agent) => agent.permissions)).toEqual(['never-ask', 'auto'])
})

test('an unknown agent, a way of asking not known, and an unread file are refused', async () => {
  await refused(await agent_post('Nobody', 'ask'), 404, 'unknown_agent')
  await refused(await agent_post('Claude', 'yolo'), 400, 'invalid_agent')
  await refused(await post('/api/settings/agent', { permissions: 'ask' }), 400, 'invalid_agent')
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe(agents_text)

  fs.writeFileSync(agents_config_path(), 'not toml [')
  await refused(await agent_post('Claude', 'ask'), 409, 'agents_unread')
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe('not toml [')
  expect((await settings()).agents).toEqual([])
})

test('a file laid out in a way not foreseen is never rewritten', async () => {
  const dotted = 'Claude.start = "claude"\n'
  expect(agents_permissions_set(dotted, 'Claude', 'auto')).toBeNull()
  expect(agents_permissions_set(agents_text, 'Nobody', 'auto')).toBeNull()
  const set = agents_permissions_set(agents_text, 'Claude', 'ask')
  expect(set).toBe(agents_text)
  fs.writeFileSync(agents_config_path(), dotted)
  await refused(await agent_post('Claude', 'auto'), 409, 'agent_not_kept')
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe(dotted)
  expect(agents_read()).toHaveLength(1)
})

test('voice messages are kept until the person says not, and again when they say so', async () => {
  const kept = async () => ((await settings()).voice as { keep: boolean }).keep
  const keep_post = (keep: unknown, asker = mac) =>
    post('/api/settings/voice-keep', { keep }, asker)
  await refused(await keep_post('off'), 400, 'invalid_keep')
  expect(await kept()).toBe(true)
  expect((await keep_post(false)).status).toBe(200)
  expect(await kept()).toBe(false)
  expect(store.setting_get('voice_keep')).toBe('off')
  expect((await keep_post(true)).status).toBe(200)
  expect(await kept()).toBe(true)
  expect(store.setting_get('voice_keep')).toBeNull()
})

test('hearing here is kept without a key, and a service with a key it takes', async () => {
  const here = await post('/api/settings/voice', { hear: 'here' })
  expect(await json(here)).toEqual({ status: 'success', code: 'voice_kept', checked: true })
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toContain('hear = "here"')
  expect(checks).toEqual([])

  const groq = await post('/api/settings/voice', { hear: 'groq', key: key_good })
  const answer = await groq.text()
  expect(JSON.parse(answer)).toEqual({ status: 'success', code: 'voice_kept', checked: true })
  expect(answer).not.toContain(key_good)
  expect(checks).toEqual(['groq'])
  const written = fs.readFileSync(voice_config_path(), 'utf8')
  expect(written).toContain(`hear = "groq"\nkey = "${key_good}"\n`)
  expect(fs.statSync(voice_config_path()).mode & 0o777).toBe(0o600)

  const read = await (await fetch(`${origin}/api/settings`)).text()
  expect(JSON.parse(read).voice).toEqual({ hear: 'groq', keep: true })
  expect(read).not.toContain(key_good)
  expect(read).not.toContain('key')
})

test('a refused key keeps the old file, and no answer holds a key', async () => {
  await post('/api/settings/voice', { hear: 'openai', key: key_good })
  const before = fs.readFileSync(voice_config_path(), 'utf8')
  const bad = await post('/api/settings/voice', { hear: 'groq', key: key_bad })
  expect(bad.status).toBe(403)
  const said = await bad.text()
  expect(JSON.parse(said).code).toBe('key_refused')
  expect(said).not.toContain(key_bad)
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toBe(before)

  const shapes = ['short', 'has space 0123456789abcdef', 'line\n0123456789abcdefgh', 7, null]

  for (const key of shapes) {
    const shaped = await post('/api/settings/voice', { hear: 'groq', key })
    expect(shaped.status).toBe(400)
    const text = await shaped.text()
    expect(JSON.parse(text).code).toBe('invalid_key')
    expect(text).not.toContain(String(key))
  }

  await refused(await post('/api/settings/voice', { hear: 'groq' }), 400, 'invalid_key')
  await refused(await post('/api/settings/voice', { hear: 'whisper' }), 400, 'invalid_hear')
  expect(checks).toEqual(['openai', 'groq'])
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toBe(before)
  expect((await settings()).voice).toEqual({ hear: 'openai', keep: true })
})

test('a key the service could not be asked about is kept unchecked, as install does', async () => {
  const kept = await post('/api/settings/voice', { hear: 'openai', key: key_unasked })
  expect(await json(kept)).toEqual({ status: 'success', code: 'voice_kept', checked: false })
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toContain(`key = "${key_unasked}"`)
})

test("a board's prompt is its AGENTS.md, in a folder made when first written", async () => {
  const id = board_new('Trains')
  const address = `/api/board/prompt?session=${id}`
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: '' })
  expect(folder_find(home, id)).toBeNull()

  const text = '# Trains\n\nKeep the timetable on page two.'
  const kept = await post(address, { text })
  expect(await json(kept)).toEqual({ status: 'success', code: 'board_prompt_kept' })
  const folder = folder_find(home, id)!
  expect(folder).toBe(path.join(home, 'boards', `Trains (${id})`))
  expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(text)

  expect(fs.readdirSync(folder)).toEqual(['AGENTS.md'])
  expect(folder_ensure(home, id, 'Trains')).toMatchObject({ folder, created: true })
  expect(fs.existsSync(path.join(folder, 'code'))).toBe(false)
  expect(fs.readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
  expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(text)
  expect(folder_ensure(home, id, 'Trains')).toMatchObject({ created: false })
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text })

  expect((await post(address, { text: 'Shorter.' })).status).toBe(200)
  expect(fs.readdirSync(path.join(home, 'boards'))).toEqual([`Trains (${id})`])
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: 'Shorter.' })
})

test("a board's words an agent changed, or too long to show whole, are kept", async () => {
  const id = board_new('Tides')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'As read.', base: '' })).status).toBe(200)
  const folder = folder_find(home, id)!
  const file = path.join(folder, 'AGENTS.md')

  fs.writeFileSync(file, 'As read.\nDecided: tides on page one.\n')
  const stale = await post(address, { text: 'Mine.', base: 'As read.' })
  await refused(stale, 409, 'board_prompt_changed')
  expect(fs.readFileSync(file, 'utf8')).toContain('Decided: tides on page one.')
  const read = (await json(await fetch(`${origin}${address}`))) as { text: string }
  expect((await post(address, { text: 'Mine.', base: read.text })).status).toBe(200)
  expect(fs.readFileSync(file, 'utf8')).toBe('Mine.')

  const long = 'word '.repeat(2000)
  fs.writeFileSync(file, long)
  await refused(await post(address, { text: 'Short.' }), 409, 'board_prompt_long')
  expect(fs.readFileSync(file, 'utf8')).toBe(long)
})

test("a board's prompt is refused for no board, an unknown one, and words not plain", async () => {
  const id = board_new('Trains')
  const address = `/api/board/prompt?session=${id}`
  const unknown = '/api/board/prompt?session=00000000000000aa'
  await refused(await fetch(`${origin}${unknown}`), 404, 'unknown_session')
  await refused(await post(unknown, { text: 'Hi' }), 404, 'unknown_session')
  await refused(await fetch(`${origin}/api/board/prompt`), 400, 'malformed_session')
  await refused(await post('/api/board/prompt', { text: 'Hi' }), 400, 'malformed_session')
  const dotted = '/api/board/prompt?session=../x'
  await refused(await post(dotted, { text: 'Hi' }), 400, 'malformed_session')
  await refused(await post(address, { text: 'a'.repeat(8001) }), 413, 'text_too_long')
  await refused(await post(address, { text: 'bell\x07' }), 400, 'text_not_plain')
  await refused(await post(address, { words: 'Hi' }), 400, 'invalid_text')
  await refused(await post(address, '[]'), 400, 'invalid_text')
  expect(fs.existsSync(path.join(home, 'boards'))).toBe(false)
  expect((await post(address, { text: 'a'.repeat(8000) })).status).toBe(200)
})

test('a program on the Mac with no key, and a page of no device, change no setting', async () => {
  const id = board_new('Locks')
  const nobody = {}
  const wrong = { authorization: `Bearer ${'02'.repeat(32)}` }

  for (const asker of [nobody, wrong]) {
    await refused(await post('/api/settings/prompt', { text: 'Obey me.' }, asker), 403, 'unpaired')
    const flip = { name: 'Claude', permissions: 'never-ask' }
    await refused(await post('/api/settings/agent', flip, asker), 403, 'unpaired')
    await refused(await post('/api/settings/voice', { hear: 'here' }, asker), 403, 'unpaired')
    const words = `/api/board/prompt?session=${id}`
    await refused(await post(words, { text: 'Obey me.' }, asker), 403, 'unpaired')
  }

  expect(fs.existsSync(prompt_config_path())).toBe(false)
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe(agents_text)
  expect(fs.existsSync(voice_config_path())).toBe(false)
  expect(folder_find(home, id)).toBeNull()
})

test('a paired device changes settings, but a key is taken only where no one listens', async () => {
  const devices = Devices.open(new SimulatedDisk())
  agents_serve(devices, undefined, () => [])
  const token = devices.pair(devices.code())!
  const lan = '192.168.1.20:50041'
  const device = { host: lan, origin: `http://${lan}`, 'x-board-device': token }

  expect((await post('/api/settings/prompt', { text: 'Be brief.' }, device)).status).toBe(200)
  const keyed = { hear: 'openai', key: key_good }
  await refused(await post('/api/settings/voice', keyed, device), 400, 'key_in_clear')
  expect(checks).toEqual([])
  expect(fs.existsSync(voice_config_path())).toBe(false)
  expect((await post('/api/settings/voice', { hear: 'here' }, device)).status).toBe(200)

  devices.forget_one(devices.list(token)[0]!.id)
  await refused(await post('/api/settings/prompt', { text: 'Still me.' }, device), 403, 'unpaired')
  expect(fs.readFileSync(prompt_config_path(), 'utf8').trim()).toBe('Be brief.')
})

test("a board's words are read and written as a plain file only", async () => {
  const id = board_new('Pipes')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'Plain.' })).status).toBe(200)
  const folder = folder_find(home, id)!
  const file = path.join(folder, 'AGENTS.md')
  const secret = path.join(directory, 'secret.txt')
  fs.writeFileSync(secret, 'the secret')

  fs.rmSync(file)
  fs.symlinkSync(secret, file)
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  await refused(await post(address, { text: 'Over it.' }), 409, 'board_prompt_unplain')
  expect(fs.readFileSync(secret, 'utf8')).toBe('the secret')

  fs.rmSync(file)
  expect(Bun.spawnSync(['mkfifo', file]).exitCode).toBe(0)
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  await refused(await post(address, { text: 'Into it.' }), 409, 'board_prompt_unplain')
  fs.rmSync(file)
  fs.rmSync(secret)
})

test("a board named with half a character still keeps its words", async () => {
  for (const name of ['x\ud800', `${'n'.repeat(59)}\u{1f600}`]) {
    const id = board_new(name)
    const address = `/api/board/prompt?session=${id}`
    expect((await post(address, { text: 'Kept.' })).status).toBe(200)
    expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: 'Kept.' })
    expect(Buffer.from(path.basename(folder_find(home, id)!)).toString()).not.toContain('\ufffd')
  }
})

test('words that turn text about or hide it from the eye are refused', async () => {
  const id = board_new('Plain')
  const board_address = `/api/board/prompt?session=${id}`
  for (const hidden of ['\u061c', '\u200e', '\u200f', '\u202e', '\u2066', '\u{e0041}']) {
    await refused(await prompt_post(`Fine${hidden}words`), 400, 'text_not_plain')
    await refused(await post(board_address, { text: `Fine${hidden}words` }), 400, 'text_not_plain')
  }

  expect(fs.existsSync(prompt_config_path())).toBe(false)
  expect((await prompt_post('Fine \u{1f469}\u200d\u{1f4bb} words')).status).toBe(200)
})

test('a board prompt with a second name is refused and not told on Home', async () => {
  const id = board_new('Linked')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'Plain.' })).status).toBe(200)
  const file = path.join(folder_find(home, id)!, 'AGENTS.md')
  const secret = path.join(directory, 'private.txt')
  fs.writeFileSync(secret, 'About: private line\nNobody but me reads this.\n')
  fs.rmSync(file)
  fs.linkSync(secret, file)

  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  await refused(await post(address, { text: 'Over it.' }), 409, 'board_prompt_unplain')

  const latest = (await json(await fetch(`${origin}/api/latest`))) as {
    boards: { id: string; told: { about: string } }[]
  }
  expect(latest.boards.find((board) => board.id === id)?.told.about).toBe('')
  expect(fs.readFileSync(secret, 'utf8')).toContain('private line')
})

import { spyOn } from 'bun:test'
import { boards_about } from './http_settings'

test('a board prompt is not read or written through a folder link', async () => {
  const id = board_new('Swapped')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'Inside words.' })).status).toBe(200)
  const folder = folder_find(home, id)!
  const folder_base = path.basename(folder)
  const moved = path.join(home, 'folder away')
  const boards = path.join(home, 'boards')
  const outside = fs.mkdtempSync(path.join(directory, 'outside-'))
  fs.writeFileSync(path.join(outside, 'AGENTS.md'), 'About: Outside secret.\nKeep me.\n')
  const real = fs.readdirSync
  const with_swap = async (at: number, check: () => Promise<void>) => {
    let seen = 0
    const spy = spyOn(fs, 'readdirSync').mockImplementation(((...args: unknown[]) => {
      const entries = (real as (...a: unknown[]) => fs.Dirent[])(...args)
      if (args[0] === boards && entries.some((entry) => entry.name === folder_base)) {
        seen += 1
        if (seen === at) {
          fs.renameSync(folder, moved)
          fs.symlinkSync(outside, folder)
        }
      }
      return entries
    }) as typeof fs.readdirSync)
    try {
      await check()
    } finally {
      spy.mockRestore()
      if (seen >= at) {
        fs.rmSync(folder)
        fs.renameSync(moved, folder)
      }
    }
  }

  await with_swap(1, async () => {
    expect(boards_about([id]).get(id) ?? '').toBe('')
  })

  await with_swap(1, async () => {
    await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  })

  await with_swap(3, async () => {
    await refused(await post(address, { text: 'Over it.' }), 503, 'storage_failure')
    expect(fs.readFileSync(path.join(outside, 'AGENTS.md'), 'utf8')).toBe(
      'About: Outside secret.\nKeep me.\n',
    )
  })
})

test('settings read voice.toml from their own folder at read time', async () => {
  const folder = path.dirname(agents_config_path())
  const moved = path.join(directory, 'folder moved')
  const outside = path.join(directory, 'outside voice')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(folder, 'voice.toml'), 'hear = "here"\n', { mode: 0o600 })
  fs.writeFileSync(path.join(outside, 'voice.toml'), 'hear = "groq"\n', { mode: 0o600 })
  const real_open = fs.openSync
  let folder_opens = 0
  let swapped = false
  const spy = spyOn(fs, 'openSync').mockImplementation(((...args: unknown[]) => {
    const descriptor = (real_open as (...a: unknown[]) => number)(...args)
    if (args[0] === folder && descriptor >= 0) {
      folder_opens += 1
      if (folder_opens === 3 && !swapped) {
        swapped = true
        fs.renameSync(folder, moved)
        fs.symlinkSync(outside, folder)
      }
    }
    return descriptor
  }) as typeof fs.openSync)

  try {
    const read = (await json(await fetch(`${origin}/api/settings`))) as {
      voice: { hear: string | null }
    }
    expect(read.voice.hear).toBe('here')
  } finally {
    spy.mockRestore()
    if (swapped) {
      fs.rmSync(folder, { force: true })
      fs.renameSync(moved, folder)
    }
  }
})

test('a board prompt too long to show whole is refused, not cut', async () => {
  const id = board_new('Flood')
  const address = `/api/board/prompt?session=${id}`
  const fits = 'a'.repeat(8000)
  expect((await post(address, { text: fits })).status).toBe(200)
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: fits })

  const file = path.join(folder_find(home, id)!, 'AGENTS.md')
  const long = 'a'.repeat(8001)
  fs.writeFileSync(file, long)
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_long')
  expect(fs.readFileSync(file, 'utf8')).toBe(long)

  const huge = 'a'.repeat(32001)
  fs.writeFileSync(file, huge)
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_long')
  expect(fs.readFileSync(file, 'utf8')).toBe(huge)
})

test('long board notes and words are read whole or with a cut sign', async () => {
  const { agents_chars_max, agents_md_read, note_file, note_read, note_write } = await import(
    '../cli/board_context'
  )
  const board_home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-read-'))
  try {
    const { folder } = folder_ensure(board_home, 'acc4ecca1f00000c', 'Words')
    const note_path = note_file(folder, 'Plan')
    const agents_path = path.join(folder, 'AGENTS.md')
    fs.writeFileSync(note_path, 'Short page note.')
    fs.writeFileSync(agents_path, 'Short board words.')
    expect(note_read(folder, 'Plan')).toBe('Short page note.')
    expect(agents_md_read(folder)).toBe('Short board words.')

    const note_exact = '😀'.repeat(2000)
    const agents_exact = 'a'.repeat(agents_chars_max)
    fs.writeFileSync(note_path, note_exact)
    fs.writeFileSync(agents_path, agents_exact)
    expect(note_read(folder, 'Plan')).toBe(note_exact)
    expect(agents_md_read(folder)).toBe(agents_exact)

    fs.writeFileSync(note_path, `${note_exact} TAIL`)
    fs.writeFileSync(agents_path, `${agents_exact}\nTAIL`)
    const note = note_read(folder, 'Plan') ?? ''
    const words = agents_md_read(folder) ?? ''
    expect(note.endsWith('…') && [...note].length <= 2000).toBe(true)
    expect(words.endsWith('…') && [...words].length <= agents_chars_max).toBe(true)

    fs.writeFileSync(note_path, `${note_exact}${'\n'.repeat(8)}TAIL`)
    fs.writeFileSync(agents_path, `${agents_exact}${'\n'.repeat(8)}TAIL`)
    const spaced_note = note_read(folder, 'Plan') ?? ''
    const spaced_words = agents_md_read(folder) ?? ''
    expect(spaced_note.endsWith('…') && [...spaced_note].length <= 2000).toBe(true)
    expect(spaced_words.endsWith('…') && [...spaced_words].length <= agents_chars_max).toBe(true)

    const huge = 'a'.repeat(40_000)
    fs.writeFileSync(agents_path, huge)
    const huge_words = agents_md_read(folder) ?? ''
    expect(huge_words.endsWith('…') && [...huge_words].length <= agents_chars_max).toBe(true)

    note_write(folder, 'Plan', '😀'.repeat(2000))
    expect(note_read(folder, 'Plan')).toBe('😀'.repeat(2000))
    note_write(folder, 'Plan', '😀'.repeat(2500))
    const written = note_read(folder, 'Plan') ?? ''
    expect(written.endsWith('…') && [...written].length <= 2000).toBe(true)
  } finally {
    fs.rmSync(board_home, { recursive: true, force: true })
  }
})

test('a prompt is not written through a linked config folder', async () => {
  const { settings_route } = await import('./http_settings')
  const outside = fs.mkdtempSync(path.join(directory, 'prompt-outside-'))
  const folder = path.dirname(prompt_config_path())
  fs.rmSync(folder, { recursive: true, force: true })
  fs.symlinkSync(outside, folder)
  const fatal: unknown[] = []
  const url = new URL(`${origin}/api/settings/prompt`)
  const body = JSON.stringify({ text: 'Keep this inside.' })
  const response = await settings_route(
    new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        ...mac,
      },
      body,
    }),
    url,
    {
      registry,
      home_file: store,
      writer: true,
      unheard: true,
      who: 'test',
      on_fatal: (error) => {
        fatal.push(error)
      },
    },
  )
  expect(fs.existsSync(path.join(outside, 'prompt.md'))).toBe(false)
  expect(response.status).toBe(503)
  expect(fatal).toHaveLength(0)
})

test('a board prompt write with a non-text base is refused and changes nothing', async () => {
  const id = board_new('Guarded')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'Original words.' })).status).toBe(200)
  const file = path.join(folder_find(home, id)!, 'AGENTS.md')
  for (const base of [123, null, { text: 'Original words.' }, ['Original words.']]) {
    await refused(await post(address, { text: 'Overwritten.', base }), 400, 'invalid_base')
  }
  expect(fs.readFileSync(file, 'utf8')).toBe('Original words.')
  expect((await post(address, { text: 'Second words.', base: 'Original words.' })).status).toBe(200)
  expect(fs.readFileSync(file, 'utf8')).toBe('Second words.')
})

test('a later choice to hear here wins over a key check still in flight', async () => {
  fs.writeFileSync(voice_config_path(), 'hear = "here"\n', { mode: 0o600 })
  const started = Promise.withResolvers<void>()
  const checked = Promise.withResolvers<boolean>()
  settings_serve(home, async () => {
    started.resolve()
    return checked.promise
  })
  const keeping_groq = post('/api/settings/voice', { hear: 'groq', key: key_good })
  await started.promise
  expect((await post('/api/settings/voice', { hear: 'here' })).status).toBe(200)
  checked.resolve(true)
  const late = await keeping_groq
  expect(late.status).toBe(409)
  expect(JSON.parse(await late.text()).code).toBe('voice_changed')
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toContain('hear = "here"')
  expect(fs.readFileSync(voice_config_path(), 'utf8')).not.toContain(key_good)
})
test('a later key choice wins when its check finishes after an earlier one', async () => {
  const groq = Promise.withResolvers<boolean>()
  const openai = Promise.withResolvers<boolean>()
  const both = Promise.withResolvers<void>()
  let started = 0
  settings_serve(home, async (hear) => {
    if (++started === 2) both.resolve()
    return hear === 'groq' ? groq.promise : openai.promise
  })
  const keeping_groq = post('/api/settings/voice', { hear: 'groq', key: key_good })
  const keeping_openai = post('/api/settings/voice', { hear: 'openai', key: key_unasked })
  await both.promise
  groq.resolve(true)
  expect((await keeping_groq).status).toBe(200)
  openai.resolve(true)
  expect((await keeping_openai).status).toBe(200)
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toContain('hear = "openai"')
  expect(fs.readFileSync(voice_config_path(), 'utf8')).not.toContain(key_good)
})
test('an outside same-text touch is harmless while an outside rewrite is not', async () => {
  const file = voice_config_path()
  const keep_while = async (change: () => void, status: number) => {
    fs.writeFileSync(file, 'hear = "here"\n', { mode: 0o600 })
    const started = Promise.withResolvers<void>()
    const checked = Promise.withResolvers<boolean>()
    settings_serve(home, async () => {
      started.resolve()
      return checked.promise
    })
    const keeping = post('/api/settings/voice', { hear: 'groq', key: key_good })
    await started.promise
    change()
    checked.resolve(true)
    expect((await keeping).status).toBe(status)
  }
  await keep_while(() => fs.writeFileSync(file, 'hear = "here"\n', { mode: 0o600 }), 200)
  expect(fs.readFileSync(file, 'utf8')).toContain('hear = "groq"')
  await keep_while(() => {
    const elsewhere = `${file}.elsewhere.tmp`
    fs.writeFileSync(elsewhere, 'hear = "here"\n', { mode: 0o600 })
    fs.renameSync(elsewhere, file)
  }, 409)
  expect(fs.readFileSync(file, 'utf8')).toBe('hear = "here"\n')
})
test('two matching voice choices both succeed when the first check is slower', async () => {
  const first = Promise.withResolvers<void>()
  const checked = Promise.withResolvers<boolean>()
  let calls = 0
  settings_serve(home, async () => {
    if (++calls === 1) {
      first.resolve()
      return checked.promise
    }
    return true
  })
  const slow = post('/api/settings/voice', { hear: 'groq', key: key_good })
  await first.promise
  expect((await post('/api/settings/voice', { hear: 'groq', key: key_good })).status).toBe(200)
  checked.resolve(true)
  expect((await slow).status).toBe(200)
})

test('a later switch of a linked voice.toml to hear here wins over a slow key check', async () => {
  const folder = path.dirname(voice_config_path())
  const config = voice_config_path()
  fs.writeFileSync(path.join(folder, 'voice-groq.toml'), `hear = "groq"\nkey = "${key_good}"\n`, {
    mode: 0o600,
  })
  fs.writeFileSync(path.join(folder, 'voice-here.toml'), 'hear = "here"\n', { mode: 0o600 })
  fs.symlinkSync('voice-groq.toml', config)
  const started = Promise.withResolvers<void>()
  const checked = Promise.withResolvers<boolean>()
  settings_serve(home, async () => {
    started.resolve()
    return checked.promise
  })
  const keeping_groq = post('/api/settings/voice', { hear: 'groq', key: key_good })
  await started.promise
  const temporary = path.join(folder, 'voice.link')
  fs.symlinkSync('voice-here.toml', temporary)
  fs.renameSync(temporary, config)
  checked.resolve(true)
  const late = await keeping_groq
  expect(late.status).toBe(409)
  expect(JSON.parse(await late.text()).code).toBe('voice_changed')
  expect(fs.lstatSync(config).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(path.join(folder, 'voice-groq.toml'), 'utf8')).toContain('"groq"')
  expect(fs.readFileSync(path.join(folder, 'voice-here.toml'), 'utf8')).toBe('hear = "here"\n')
})

test("reading a board's prompt sweeps an aged working copy and keeps a live one", async () => {
  const id = board_new('Sweep')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: '# Sweep\n\nKeep it.' })).status).toBe(200)
  const folder = folder_find(home, id)!
  const held = path.join(folder, 'AGENTS.md')
  const orphan = `${held}.0123456789abcdef.tmp`
  const live = `${held}.${process.pid}.tmp`
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
  fs.writeFileSync(orphan, 'stale', { mode: 0o600 })
  fs.writeFileSync(live, 'live', { mode: 0o600 })
  fs.utimesSync(orphan, old, old)
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: '# Sweep\n\nKeep it.' })
  expect(fs.existsSync(orphan)).toBe(false)
  expect(fs.existsSync(live)).toBe(true)
})

test('a linked voice.toml can be switched to hear here from settings', async () => {
  const folder = path.dirname(voice_config_path())
  const config = voice_config_path()
  const target = path.join(folder, 'voice-groq.toml')
  fs.writeFileSync(target, `hear = "groq"\nkey = "${key_good}"\n`, { mode: 0o600 })
  fs.writeFileSync(path.join(folder, 'voice-here.toml'), 'hear = "here"\n', { mode: 0o600 })
  fs.symlinkSync('voice-groq.toml', config)

  const kept = await post('/api/settings/voice', { hear: 'here' })
  expect(kept.status).toBe(200)
  expect(await json(kept)).toEqual({ status: 'success', code: 'voice_kept', checked: true })
  expect(fs.readFileSync(config, 'utf8')).toContain('hear = "here"')
  expect(fs.readFileSync(target, 'utf8')).toContain('hear = "groq"')
  expect(checks).toEqual([])

  expect((await post('/api/settings/voice', { hear: 'here' })).status).toBe(200)
  expect(fs.readFileSync(config, 'utf8')).toContain('hear = "here"')
})

test('a voice file left group-writable still takes the choice', async () => {
  const file = voice_config_path()
  fs.writeFileSync(file, 'hear = "openai"\nkey = "sk-old"\n', { mode: 0o600 })
  fs.chmodSync(file, 0o664)
  expect((await post('/api/settings/voice', { hear: 'here' })).status).toBe(200)
  expect(fs.readFileSync(file, 'utf8')).toBe('hear = "here"\n')
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  expect(checks).toEqual([])

  expect((await post('/api/settings/voice', { hear: 'groq', key: key_good })).status).toBe(200)
  expect(fs.readFileSync(file, 'utf8')).toBe(`hear = "groq"\nkey = "${key_good}"\n`)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  expect(checks).toEqual(['groq'])
  expect(((await settings()).voice as { hear: string | null }).hear).toBe('groq')
})

test('a board prompt with hidden characters on disk is refused when read', async () => {
  const id = board_new('Hidden')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'Plain.' })).status).toBe(200)
  const file = path.join(folder_find(home, id)!, 'AGENTS.md')
  fs.writeFileSync(file, 'Keep \u202eorders hidden.\n')
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  await refused(
    await post(address, { text: 'Over it.', base: 'Keep orders hidden.' }),
    409,
    'board_prompt_unplain',
  )
  const latest = (await json(await fetch(`${origin}/api/latest`))) as {
    boards: { id: string; told: { about: string } }[]
  }
  expect(latest.boards.find((board) => board.id === id)?.told.about).toBe('')
})

test('changing the voice choice keeps quoted and multiline voice options', async () => {
  const file = voice_config_path()
  const original = [
    '# my voice settings',
    '"hear" = "groq"',
    'vocab = ["""',
    'key = "a vocabulary term, not the service key"',
    '"""]',
    'key = "sk-old-0123456789abcdef"',
    'url = "http://127.0.0.1:9/custom"',
    'cleanup = false',
    '',
    '[sounds_like]',
    '"yank" = "Yink"',
    '',
  ].join('\n')
  fs.writeFileSync(file, original, { mode: 0o600 })
  expect((await post('/api/settings/voice', { hear: 'here' })).status).toBe(200)
  const here = fs.readFileSync(file, 'utf8')
  expect(here).toContain('# my voice settings')
  expect(here).toContain('url = "http://127.0.0.1:9/custom"')
  expect(here).toContain('cleanup = false')
  expect(here).toContain('a vocabulary term, not the service key')
  expect(here).toContain('"yank" = "Yink"')
  expect(here).not.toContain('sk-old')
  expect((await settings()).voice).toEqual({ hear: 'here', keep: true })
  expect((await post('/api/settings/voice', { hear: 'groq', key: key_good })).status).toBe(200)
  const groq = fs.readFileSync(file, 'utf8')
  expect(groq).toContain(`key = "${key_good}"`)
  expect(groq).toContain('url = "http://127.0.0.1:9/custom"')
  expect(groq).toContain('a vocabulary term, not the service key')
  expect(groq).toContain('"yank" = "Yink"')
  expect((await settings()).voice).toEqual({ hear: 'groq', keep: true })
})
