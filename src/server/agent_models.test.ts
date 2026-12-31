import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { offer_max, thinkers_checked, thinker_about_max } from '../shared/agent_models'
import {
  ModelBook,
  agy_listed,
  claude_listed,
  codex_listed,
  fresh_ms,
  models_ask,
  retry_ms,
  settings_files,
  settings_stamp,
  thinkers_offered,
  type Listed,
} from './agent_models'
import type { AgentConfig } from './agents_config'

const claude_models = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
  {
    value: 'opus',
    resolvedModel: 'claude-opus-5-5',
    displayName: 'Opus 5.5',
    description: 'For complex work and everyday tasks',
  },
  {
    value: 'fable',
    resolvedModel: 'claude-fable-5-2',
    displayName: 'Fable 5.2',
    description: 'For your toughest challenges',
  },
  {
    value: 'sonnet',
    resolvedModel: 'claude-sonnet-5-5',
    displayName: 'Sonnet 5.5',
    description: 'Most efficient for simpler tasks',
  },
  {
    value: 'haiku',
    resolvedModel: 'claude-haiku-5-5',
    displayName: 'Haiku 5.5',
    description: 'Fastest for quick answers',
  },
  {
    value: 'claude-opus-4-8',
    resolvedModel: 'claude-opus-4-8',
    displayName: 'Opus 4.8',
    overflow: true,
  },
]

const codex_list = {
  data: [
    {
      model: 'gpt-6.2-sol',
      displayName: 'GPT-6.2-Sol',
      description: 'Fast, go-to model for coding and everyday work.',
      hidden: false,
      isDefault: true,
    },
    {
      model: 'gpt-6.2-astra',
      displayName: 'GPT-6.2-Astra',
      description: 'Our most capable model for complex coding and professional work.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-6.1-terra',
      displayName: 'GPT-6.1 Terra',
      description: 'Efficient model that excels at visual understanding and computer use.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-6.1-sol',
      displayName: 'GPT-6.1-Sol',
      description: 'Previous generation model for coding and everyday work.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-6-luna',
      displayName: 'GPT-6-Luna',
      description: 'Fast and affordable model for easier tasks.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-reserve',
      displayName: 'GPT-Reserve',
      description: 'Fast and affordable agentic coding model.',
      hidden: true,
      isDefault: false,
    },
  ],
  nextCursor: null,
}

const ids = (listed: { models: readonly { id: string }[] }) => listed.models.map((one) => one.id)

test("Claude offers its first three current models, without Haiku", () => {
  const listed = claude_listed(claude_models)!
  expect(listed.usual).toBe('opus')
  const offered = thinkers_offered(listed, undefined)
  expect(offered).toEqual({
    models: [
      { id: 'opus', name: 'Opus 5.5', about: 'For complex work and everyday tasks' },
      { id: 'fable', name: 'Fable 5.2', about: 'For your toughest challenges' },
      { id: 'sonnet', name: 'Sonnet 5.5', about: 'Most efficient for simpler tasks' },
    ],
    chosen: 'opus',
  })
  expect(thinkers_checked({ Claude: offered }, 8)).toEqual({ Claude: offered })

  expect(thinkers_offered(listed, 'fable').chosen).toBe('fable')
  const older = thinkers_offered(listed, 'claude-opus-4-8')
  expect(ids(older)).toEqual(['opus', 'fable', 'sonnet', 'claude-opus-4-8'])
  expect(older.models[3]).toEqual({ id: 'claude-opus-4-8', name: 'Opus 4.8', about: '' })
  const unknown = thinkers_offered(listed, 'mystery-1')
  expect(unknown.models[3]).toEqual({ id: 'mystery-1', name: 'mystery-1', about: '' })
  expect(thinkers_checked({ Claude: unknown }, 8)).not.toBeNull()

  expect(claude_listed([{ value: 'default' }, { value: '-x' }])).toBeNull()
  expect(claude_listed('no')).toBeNull()
})

test("Codex's few are its first, the one its config names ticked, else its default", () => {
  const listed = codex_listed(codex_list, 'gpt-6.2-astra')!
  const offered = thinkers_offered(listed, undefined)
  expect(ids(offered)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra'])
  expect(offered.chosen).toBe('gpt-6.2-astra')
  expect(offered.models[1]!.about).toBe(
    'Our most capable model for complex coding and professional work.',
  )
  expect(codex_listed(codex_list, undefined)!.usual).toBe('gpt-6.2-sol')
  expect(codex_listed(codex_list, 'gpt-gone')!.usual).toBe('gpt-6.2-sol')

  expect(ids(thinkers_offered(listed, 'gpt-reserve'))).toContain('gpt-reserve')
  expect(codex_listed({ data: [] }, undefined)).toBeNull()
  expect(codex_listed(null, undefined)).toBeNull()
})

const agy_models_sample = [
  'Fetching available models...',
  'gemini-4-neon-high\tGemini Neon (High)',
  'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
  'gemini-4-neon-medium\tGemini Neon (Medium)',
  'gemini-4-neon-low\tGemini Neon (Low)',
  'gemini-4-carbon-medium\tGemini Carbon (Medium)',
  'gemini-4-carbon-high\tGemini Carbon (High)',
  'gemini-4-carbon-low\tGemini Carbon (Low)',
  'gemini-helium-high\tGemini Helium (High)',
  'gemini-helium-xhigh\tGemini Helium (XHigh)',
  'gemini-helium-medium\tGemini Helium (Medium)',
  'gemini-helium-low\tGemini Helium (Low)',
  'gemini-4-hydrogen-high\tGemini Hydrogen (High)',
  'gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
].join('\n')

test('agy lists only Gemini families and launches each thinking level as its variant', async () => {
  const listed = agy_listed(agy_models_sample)!
  const model = 'gemini-4-neon-xhigh'
  const agent = { ...claude, start: 'agy', model }
  let on = true
  const book = new ModelBook(async () => listed, () => 1, () => '', () => on)
  const offer = await book.offered(agent)
  const levels = ['low', 'medium', 'high', 'xhigh'] as const
  expect(offer?.chosen).toBe(model)
  expect(offer?.models.map((one) => one.name)).toEqual([
    'Gemini Neon', 'Gemini Carbon', 'Gemini Helium', 'Gemini Hydrogen',
    'Orchestrator (Neon)', 'Orchestrator (Carbon)',
  ])
  expect(offer?.models[0]).toEqual({
    id: model, name: 'Gemini Neon', about: '', efforts: levels, level_required: true,
  })
  expect(offer?.models[2]).toEqual({
    id: 'gemini-helium-high', name: 'Gemini Helium', about: '', efforts: levels,
    level_required: true,
  })
  expect(offer?.models[4]).not.toHaveProperty('efforts')
  expect(thinkers_checked({ Antigravity: offer }, 8)).not.toBeNull()
  for (const effort of levels) {
    expect(book.resolve_effort(agent, model, effort)).toEqual({
      model: 'gemini-4-neon-' + effort, effort: undefined,
    })
    expect(book.resolve_effort(agent, 'gemini-helium-high', effort)).toEqual({
      model: 'gemini-helium-' + effort, effort: undefined,
    })
  }
  expect(book.resolve_effort(agent, model, 'max')).toBeNull()
  expect(book.resolve_effort(agent, 'gemini-4-carbon-medium', 'xhigh')).toBeNull()
  expect(book.levels(agent, 'gemini-helium-medium')).toEqual({
    model: 'gemini-helium-high', efforts: levels, level: 'medium',
  })
  const configured = { ...agent, model: 'claude-opus-5-5-medium' }
  expect((await book.offered(configured))?.models.at(-1)?.name).toBe('Claude Opus 5.5')
  expect(book.resolve_effort(configured, 'claude-opus-5-5-medium', 'high')).toEqual({
    model: 'claude-opus-5-5-high', effort: undefined,
  })
  const carbon = { ...agent, model: 'gemini-4-carbon-medium' }
  expect((await book.offered(carbon))?.chosen).toBe('gemini-4-carbon-medium')
  expect(book.resolve_effort(carbon, carbon.model, 'xhigh')).toBeNull()
  on = false
  expect(book.resolve_effort(agent, model, 'high')).toBeNull()
  expect((await book.offered(agent))?.models.map((one) => one.name)).toEqual([
    'Gemini Neon (High)', 'Gemini Neon (XHigh)', 'Gemini Neon (Medium)',
  ])
})

test("agy's own model is offered when it lists no Gemini model", () => {
  const lines = agy_models_sample.split('\n').filter((line) => !line.startsWith('gemini-'))
  const own = 'claude-opus-5-5-medium'
  const listed = agy_listed(lines.join('\n'), own)!
  expect(thinkers_offered(listed, own, true)).toMatchObject({
    chosen: own, models: [{ id: own, name: 'Claude Opus 5.5' }],
  })
  expect(agy_listed(lines.join('\n'))).toBeNull()
  expect(agy_listed(lines.join('\n'), 'not-listed')).toBeNull()
  expect(agy_listed(agy_models_sample, own)).toEqual(agy_listed(agy_models_sample))
})

test('agy offers as many families as a picker holds, however many it lists', () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => `gemini-${i}-low\tGemini ${i} (Low)`).join('\n')
  const names = (listed: Listed, own?: string) =>
    thinkers_offered(listed, own, true).models.map((one) => one.name)
  const full = names(agy_listed(lines(offer_max))!)
  expect(full).toHaveLength(offer_max)

  const many = agy_listed(lines(1000))!
  const last = many.models.at(-1)!
  const { variant } = last
  let looks = 0
  Object.defineProperty(last, 'variant', { get: () => (looks++, variant) })
  expect(names(many)).toEqual(full)
  expect(looks).toBeLessThanOrEqual(offer_max)
  expect(names(many, last.id)).toEqual([...full.slice(0, -1), 'Gemini 999'])
})

test('levels are read from each program and checked again at the page', () => {
  const levels = ['low', 'low', null, 'high', '--flag']
  const listed = claude_listed([
    { value: 'opus', supportsEffort: false, supportedEffortLevels: levels },
    { value: 'haiku', supportsEffort: true, supportedEffortLevels: levels },
  ])!
  const offered = thinkers_offered(listed, undefined, true)
  expect(offered.models[0]).not.toHaveProperty('efforts')
  expect(offered.models[1]?.efforts).toEqual(['low', 'high'])
  expect(thinkers_checked({ Claude: offered }, 8)).not.toBeNull()
  for (const efforts of [['--flag'], ['low', 'low'], [], 'high', null]) {
    const models = [{ ...offered.models[0], efforts }]
    expect(thinkers_checked({ Claude: { ...offered, models } }, 8)).toBeNull()
  }
  const supportedReasoningEfforts = [{ reasoningEffort: 'xhigh' }, null, { reasoningEffort: 'max' }]
  const codex = codex_listed({ data: [{ model: 'sol', supportedReasoningEfforts }] }, null)!
  expect(thinkers_offered(codex, undefined, true).models[0]?.efforts).toEqual(['xhigh', 'max'])
})

test('what a model is for is said briefly, and a page checks what it reads', () => {
  const long = 'word '.repeat(80)
  const listed = claude_listed(
    [{ value: 'fable', displayName: 'Fable', description: long }],
  )!
  const about = listed.models[0]!.about
  expect(about.length).toBe(thinker_about_max)
  expect(about.endsWith('…')).toBe(true)

  const one = { id: 'fable', name: 'Fable', about: '' }
  expect(thinkers_checked({ Claude: { models: [one], chosen: 'fable' } }, 8)).not.toBeNull()
  for (const bad of [
    { Claude: { models: [one], chosen: 'opus' } },
    { Claude: { models: [], chosen: 'fable' } },
    { Claude: { models: Array.from({ length: offer_max + 1 }, () => one), chosen: 'fable' } },
    { Claude: { models: [{ ...one, id: '-x' }], chosen: '-x' } },
    { ' Claude ': { models: [one], chosen: 'fable' } },
    [],
    null,
  ]) {
    expect(thinkers_checked(bad, 8)).toBeNull()
  }
})

const claude: AgentConfig = { name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }

test('the book asks a program once, again an hour on, and sooner when it did not say', async () => {
  let now_ms = 0
  const answers: (Listed | null)[] = []
  let asked = 0
  const book = new ModelBook(
    async () => {
      asked += 1
      return answers.shift() ?? null
    },
    () => now_ms,
    () => '',
  )
  const listed = claude_listed(claude_models)!

  answers.push(listed)
  expect((await book.offered(claude))?.chosen).toBe('opus')
  expect(await book.offered({ ...claude, model: 'fable' })).toMatchObject({ chosen: 'fable' })
  expect(asked).toBe(1)
  expect(book.allows(claude, 'sonnet')).toBe(true)
  expect(book.allows(claude, 'gpt-9')).toBe(false)
  expect(book.allows({ ...claude, model: 'gpt-9' }, 'gpt-9')).toBe(true)

  now_ms += fresh_ms
  expect(await book.offered(claude)).not.toBeNull()
  await Bun.sleep(0)
  expect(asked).toBe(2)
  now_ms += fresh_ms - 1
  await book.offered(claude)
  expect(asked).toBe(2)

  const other = { ...claude, start: 'claude --other' }
  expect(await book.offered(other)).toBeNull()
  expect(asked).toBe(3)
  await book.offered(other)
  expect(asked).toBe(3)
  now_ms += retry_ms
  answers.push(listed)
  expect(await book.offered(other)).not.toBeNull()
  expect(asked).toBe(4)
})

test('the book asks agy again at once when the agent is given a model', async () => {
  const own = 'claude-opus-5-5-medium'
  const list = `${own}\tClaude Opus 5.5 (Medium)`
  const book = new ModelBook(async ({ model }) => agy_listed(list, model), () => 1, () => '')
  const agy = { ...claude, start: 'agy' }
  expect(await book.offered(agy)).toBeNull()
  expect((await book.offered({ ...agy, model: own }))?.chosen).toBe(own)
})

test("the book asks at once when its program's settings change, as Codex's model did", async () => {
  let stamp = '1'
  let asked = 0
  const listed = claude_listed(claude_models)!
  const book = new ModelBook(
    async () => {
      asked += 1
      return listed
    },
    () => 0,
    () => stamp,
  )

  await book.offered(claude)
  await book.offered(claude)
  expect(asked).toBe(1)
  stamp = '2'
  expect(await book.offered(claude)).not.toBeNull()
  expect(asked).toBe(2)
})

test("a program's settings are stamped with when each last changed", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
  const was = process.env.CODEX_HOME
  process.env.CODEX_HOME = home

  try {
    const codex: AgentConfig = { ...claude, name: 'ChatGPT', start: 'codex', folder: home }
    expect(settings_files(codex)).toEqual([
      path.join(home, 'config.toml'),
      path.join(home, '.codex', 'config.toml'),
    ])
    expect(settings_stamp(codex)).toBe('0 0')
    fs.writeFileSync(path.join(home, 'config.toml'), 'model = "gpt-6.2-astra"\n')
    fs.utimesSync(path.join(home, 'config.toml'), 1000, 1000)
    const before = settings_stamp(codex)
    expect(before).toBe('1000000 0')
    fs.utimesSync(path.join(home, 'config.toml'), 2000, 2000)
    expect(settings_stamp(codex)).not.toBe(before)
    expect(settings_files({ ...claude, start: 'agy' })).toEqual([])
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = was
    fs.rmSync(home, { recursive: true, force: true })
  }
})

const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-models-')))
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }))

test('each program is asked for its models; a failing program gives none', async () => {
  const fake_claude = `${process.execPath} ${path.resolve('tests/fake_claude.ts')}`
  const asked = await models_ask({ ...claude, start: fake_claude, folder, notes: 'haiku' })
  expect(ids(asked!)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'fake-opus-1'])
  expect(ids(thinkers_offered(asked!, undefined))).toEqual(['opus', 'fable', 'sonnet'])

  const codex = path.join(folder, 'codex')
  const said = JSON.stringify(codex_list)
  fs.writeFileSync(
    codex,
    [
      `#!${process.execPath}`,
      "import { createInterface } from 'node:readline'",
      "if (process.argv[2] !== 'app-server') process.exit(2)",
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const { id, method, params } = JSON.parse(line)',
      `  if (method === 'model/list') console.log(JSON.stringify({ id, result: ${said} }))`,
      "  if (method === 'config/read' && params.cwd === process.cwd())",
      "    console.log(JSON.stringify({ id, result: { config: { model: 'gpt-6.2-astra' } } }))",
      '}',
    ].join('\n'),
    { mode: 0o755 },
  )
  const chatgpt = { name: 'ChatGPT', start: codex, permissions: 'ask' as const, folder }
  const listed = await models_ask(chatgpt)
  expect(listed?.usual).toBe('gpt-6.2-astra')
  expect(ids(thinkers_offered(listed!, undefined))).toEqual([
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-terra',
  ])

  const agy = path.join(folder, 'agy')
  const own = 'claude-opus-5-5-low'
  const line = JSON.stringify(`${own}\tClaude Opus 5.5 (Low)`)
  fs.writeFileSync(agy, `#!${process.execPath}\nconsole.log(${line})\n`, { mode: 0o755 })
  expect((await models_ask({ ...claude, start: agy, folder, model: own }))?.usual).toBe(own)

  expect(await models_ask({ ...claude, start: 'false', folder })).toBeNull()
  expect(await models_ask({ ...claude, start: path.join(folder, 'missing'), folder })).toBeNull()
})

test('a model whose program hides text behind marks is offered plainly', () => {
  const listed = claude_listed([
    { value: 'fast', displayName: 'Fast‮model', description: 'Quick\u{e0041} answers' },
  ])!
  const offered = thinkers_offered(listed, undefined)
  expect(offered.models[0]).toEqual({ id: 'fast', name: 'Fastmodel', about: 'Quick answers' })
  expect(thinkers_checked({ Claude: offered }, 8)).toEqual({ Claude: offered })
})

test('an offered model name past its bound keeps what fits and marks the cut', async () => {
  const { thinker_name_max } = await import('../shared/agent_models')
  const fits = 'n'.repeat(thinker_name_max)
  const long = 'n'.repeat(thinker_name_max + 7)
  const listed = claude_listed([
    { value: 'fable', displayName: fits, description: '' },
    { value: 'opus', displayName: long, description: '' },
  ])!
  const offered = thinkers_offered(listed, undefined)
  expect(offered.models[0]?.name).toBe(fits)
  expect(offered.models[1]?.name).toBe(`${'n'.repeat(thinker_name_max - 1)}…`)

  const unlisted = 'm'.repeat(thinker_name_max + 5)
  const own = thinkers_offered(listed, unlisted)
  expect(own.models.at(-1)?.name).toBe(`${'m'.repeat(thinker_name_max - 1)}…`)
})

test('an empty or relative agent home falls back to the default whole path', () => {
  const saved = {
    CODEX_HOME: process.env.CODEX_HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  }
  try {
    for (const value of ['', 'relative-home']) {
      process.env.CODEX_HOME = value
      process.env.CLAUDE_CONFIG_DIR = value
      const codex_home = settings_files({ ...claude, start: 'codex' })
      const claude_home = settings_files({ ...claude, start: 'claude' })
      expect(codex_home).toEqual([
        path.join(os.homedir(), '.codex', 'config.toml'),
        path.join(claude.folder, '.codex', 'config.toml'),
      ])
      expect(claude_home).toEqual([
        path.join(os.homedir(), '.claude', 'settings.json'),
        path.join(claude.folder, '.claude', 'settings.json'),
        path.join(claude.folder, '.claude', 'settings.local.json'),
      ])
      expect(() => settings_stamp({ ...claude, start: 'codex' })).not.toThrow()
      expect(() => settings_stamp(claude)).not.toThrow()
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('an empty or relative config home still gives settings whole paths', async () => {
  const { agents_config_path, prompt_config_path } = await import('./agents_config')
  const { voice_config_path } = await import('../cli/install_voice')
  const saved = process.env.XDG_CONFIG_HOME
  try {
    for (const value of ['', 'relative-config']) {
      process.env.XDG_CONFIG_HOME = value
      for (const file of [agents_config_path(), prompt_config_path(), voice_config_path()]) {
        expect(path.isAbsolute(file)).toBe(true)
      }
    }
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = saved
  }
})

test('a helper whose exited child leaves its output pipe held still settles', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-held-')))
  const late = path.join(root, 'late')
  const agy = path.join(root, 'agy')
  fs.writeFileSync(
    agy,
    [
      '#!/bin/sh',
      'if [ "$1" = models ]; then',
      `  (sleep 21; printf late && echo wrote >> '${late}') &`,
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'),
    { mode: 0o755 },
  )
  try {
    const started_ms = Date.now()
    expect(await models_ask({ ...claude, start: agy, folder: root })).toBeNull()
    let written = false
    while (Date.now() - started_ms < 26_000) {
      if (fs.existsSync(late)) {
        written = true
        break
      }
      await Bun.sleep(250)
    }
    expect(written).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 60_000)
