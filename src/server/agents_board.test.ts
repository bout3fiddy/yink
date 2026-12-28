// Starting, ending and answering agents from a board, at the routes a page uses: who may (the
// Mac, or a device paired with it), what the page is told while one starts, and what is kept.
// Method: drive `whiteboard_route` on a simulated registry, with the host's launch recorded.

import type { WorkflowAbout } from '../shared/workflows'
import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CodexBridge } from '../cli/codex_bridge'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import {
  agent_speaks,
  agents_default,
  agents_model_save,
  agents_model_set,
  agents_parse,
  agy_drawer_argv,
  claude_argv,
  codex_argv,
  codex_thread,
  codex_drawer_thread,
  drawer_argv,
  note_argv,
  tidy_argv,
  type AgentConfig,
} from './agents_config'
import { claude_listed } from './agent_models'
import { BoardRegistry } from './board_registry'
import { Devices, code_pairs_max, device_code_ms } from './devices'
import {
  agents_serve,
  device_code_route,
  device_pair_route,
  thinking_report_route,
  gauges_report_route,
  thinking_wanted,
  type Models,
} from './http_agents'
import { whiteboard_route } from './http_whiteboard'

const key = '2'.repeat(64)
const claude: AgentConfig = { name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }

function post(action: string, session: string, body: object, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body)
  return new Request(`http://mac.local/api/whiteboard/${action}?session=${session}`, {
    method: 'POST',
    body: text,
    headers: {
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(text)}`,
      ...headers,
    },
  })
}

async function board(models?: Models) {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  const created = registry.create('Agents')

  if (created.kind !== 'created') throw Error('expected a board')

  const session = created.session.id
  const launched: string[] = []
  let ended = () => {}
  const devices = Devices.open(new SimulatedDisk(), time)
  const launch = (
    board: string,
    agent: string,
    chat?: string,
    model?: string,
    effort?: string,
    _asleep?: string,
    _take?: string,
    about?: WorkflowAbout,
  ) => {
    const thinking = model === undefined ? '' : `@${model}`
    const carried = chat === undefined ? '' : ':' + chat
    const level = effort === undefined ? '' : '/' + effort
    const run = about?.run === undefined ? '' : '#' + about.run
    const purpose = about === undefined ? '' : ` for ${about.workflow}${run}`
    launched.push(board + ':' + agent + carried + thinking + level + purpose)
    return { ended: new Promise<void>((resolve) => (ended = resolve)) }
  }
  const advance = (ms: number) => time.advance(ms)
  agents_serve(devices, launch, () => [claude], models)
  const route = (request: Request, local: boolean) =>
    whiteboard_route(request, registry, session, key, local)
  const chat = async () =>
    (
      await route(new Request(`http://mac.local/api/whiteboard/chat?session=${session}`), false)
    ).json()
  return { advance, registry, session, launched, devices, route, chat, end: () => ended() }
}

// The agents a board offers are one module's state: other files' boards offer none.
afterAll(() =>
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  ),
)

test('the Mac starts an agent where none is; the page says it starts until it joins', async () => {
  const { registry, session, launched, route, chat } = await board()
  expect(await chat()).toMatchObject({ code: 'not_linked', startable: ['Claude'] })

  // From another device, unpaired, nothing starts; an unknown agent is no agent.
  const unpaired = await route(post('agent/start', session, { agent: 'Claude' }), false)
  expect(unpaired.status).toBe(403)
  expect((await unpaired.json()).code).toBe('unpaired')
  expect((await route(post('agent/start', session, { agent: 'Codex' }), true)).status).toBe(404)
  expect(launched).toEqual([])

  expect((await route(post('agent/start', session, { agent: 'Claude' }), true)).status).toBe(200)
  expect(launched).toEqual([`${session}:Claude`])
  expect(await chat()).toMatchObject({ starting: 'Claude' })

  // One start at a time: a second press while it starts starts nothing more.
  expect((await route(post('agent/start', session, { agent: 'Claude' }), true)).status).toBe(409)
  expect(launched).toHaveLength(1)

  // It joins under the name it chose, and the page sees that agent, no longer starting.
  expect(typeof registry.change_members(key, session, 'Quill')).toBe('object')
  const joined = await chat()
  expect(joined.crew).toEqual(['Quill'])
  expect(joined).not.toHaveProperty('starting')
  registry.close()
})

// A member joined, or the reason it was refused.
function member_joined(registry: BoardRegistry, session: string, label: string, chat?: string) {
  const joined = registry.change_members(key, session, label, undefined, undefined, chat)

  if (typeof joined === 'string' || joined.member === null) throw Error('expected a member')

  return joined.member
}

function member_left(registry: BoardRegistry, session: string, id: string) {
  const revision = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, id, revision)).toBe('object')
}

test('an agent started into an earlier chat carries it on, and joins into it', async () => {
  const { registry, session, launched, route, chat, end } = await board()
  const fern = member_joined(registry, session, 'Fern')
  member_left(registry, session, fern.id)
  const carry = (body: object) => route(post('agent/start', session, body), true)
  expect((await carry({ agent: 'Claude', chat: 7 })).status).toBe(400)
  expect((await carry({ agent: 'Claude', chat: fern.id })).status).toBe(200)
  expect(launched).toEqual([`${session}:Claude:${fern.id}`])
  end()

  // It joins carrying Fern's chat, by Fern's id, even by Fern's name; the page is told which
  // chat each agent is in.
  const ash = member_joined(registry, session, 'Fern', fern.id)
  expect(ash).toMatchObject({ label: 'Fern', chat: fern.id })
  const moss = member_joined(registry, session, 'Moss')
  expect(await chat()).toMatchObject({ crew: ['Fern', 'Moss'], members: [ash, moss] })
  expect(registry.members(session).map((member) => member.chat)).toEqual([fern.id, undefined])
  registry.close()
})

// A workflow's Edit or Investigate panel tells the agent it starts which workflow, and run, it
// is for; that agent begins a chat of its own.
test('an agent started from a workflow panel is told which workflow and run', async () => {
  const { session, launched, route, end } = await board()
  const start = (body: object) => route(post('agent/start', session, body), true)
  const workflow = 'a'.repeat(16)
  const run = 'b'.repeat(16)
  const refused = [{ workflow: 'one' }, { workflow, run: 7 }, { workflow, extra: true }, 'about']

  for (const about of refused) {
    const answer = await start({ agent: 'Claude', about })
    expect(answer.status).toBe(400)
    expect((await answer.json()).code).toBe('invalid_about')
  }

  // A new chat, one of the workflow's carried on, and one about a run.
  const chat = 'm-' + 'c'.repeat(16) + '-1'
  expect(launched).toEqual([])
  expect((await start({ agent: 'Claude', about: { workflow } })).status).toBe(200)
  end()
  expect((await start({ agent: 'Claude', chat, about: { workflow } })).status).toBe(200)
  end()
  expect((await start({ agent: 'Claude', about: { workflow, run } })).status).toBe(200)
  expect(launched).toEqual([
    `${session}:Claude for ${workflow}`,
    `${session}:Claude:${chat} for ${workflow}`,
    `${session}:Claude for ${workflow}#${run}`,
  ])
})

// A page that started an agent knows it by name only once it is sure: a workflow run's own agent
// may join in between, and a run's agent that has left may give its name to the new one.
test('the board names the agent the person started, not a run agent joined meanwhile', async () => {
  const { registry, session, route, chat } = await board()
  const workflows = registry.workflows()
  const added = workflows.add({ name: 'Audit', board: session, recipe: 'Audit.', schedule: null })
  if (!added.ok || added.workflow === undefined) throw Error('expected a workflow')
  const played = workflows.play(added.workflow.id, 'first', { kind: 'person' })
  if (!played.ok || played.run === undefined) throw Error('expected a run')
  expect((await route(post('agent/start', session, { agent: 'Claude' }), true)).status).toBe(200)

  // The run's agent joins first: while its run waits for it, nobody is named.
  const rook = member_joined(registry, session, 'Rook')
  expect(await chat()).not.toHaveProperty('started')
  expect(workflows.take(played.run.request_id, rook, 'Claude')).toBe('taken')
  expect(await chat()).not.toHaveProperty('started')

  // The one started joins: it is named, and stays named.
  member_joined(registry, session, 'Wren')
  expect(await chat()).toMatchObject({ started: 'Wren', crew: ['Rook', 'Wren'] })
  member_joined(registry, session, 'Sage')
  expect(await chat()).toMatchObject({ started: 'Wren' })
  registry.close()
})

// An agent started from the plus took the name of one that had left, and the board put it in
// that agent's chat. It is in a chat of its own: its id, and no chat carried on.
test('an agent started by the name of one that has left begins a chat of its own', async () => {
  const { registry, session, chat } = await board()
  const before = member_joined(registry, session, 'Gimbal')
  member_left(registry, session, before.id)
  const now = member_joined(registry, session, 'Gimbal')
  expect(now.id).not.toBe(before.id)
  expect(now).not.toHaveProperty('chat')
  expect(await chat()).toMatchObject({ crew: ['Gimbal'], members: [now] })
  registry.close()
})

// Until 2026-12-09 an agent carried on a chat named by the name of the agent that began it. The
// page is told that chat by the id of the agent of that name that joined last before it.
test("a chat carried on by the name of its first agent is told by that agent's id", async () => {
  const { registry, session, chat } = await board()
  const fern = member_joined(registry, session, 'Fern')
  const ash = member_joined(registry, session, 'Ash', 'Fern')
  expect(ash.chat).toBe('Fern')
  expect(await chat()).toMatchObject({ members: [fern, { ...ash, chat: fern.id }] })
  registry.close()
})

test('Start accepts only a level offered for this model with thinking on', async () => {
  let on = false
  const listed = claude_listed([
    { value: 'opus', supportedEffortLevels: ['high'] },
    { value: 'haiku', supportedEffortLevels: ['low'] },
  ])
  const { registry, session, launched, route } = await board({
    ask: async () => listed,
    save: () => true,
    settings: () => '',
    thinking: () => on,
  })
  const offer = async () => {
    const url = 'http://mac.local/api/whiteboard/agent/models?session=' + session
    return (await (await route(new Request(url), true)).json()).thinkers.Claude.models
  }
  const start = (effort: unknown, model?: string) =>
    route(post('agent/start', session, { agent: 'Claude', model, effort }), true)

  expect((await offer())[1]).not.toHaveProperty('efforts')
  expect((await start('low', 'haiku')).status).toBe(400)
  on = true
  expect((await offer())[1].efforts).toEqual(['low'])
  expect((await start('low')).status).toBe(400)
  for (const effort of ['high', '--help', null, 2]) {
    expect((await (await start(effort, 'haiku')).json()).code).toBe('unknown_effort')
  }
  expect(launched).toEqual([])
  expect((await start('low', 'haiku')).status).toBe(200)
  expect(launched).toEqual([session + ':Claude@haiku/low'])
  registry.close()
})

test("the page is offered each agent's models, and Start takes one and keeps it", async () => {
  const models = [
    { value: 'default', resolvedModel: 'o' },
    { value: 'opus', resolvedModel: 'o', displayName: 'Opus', description: 'For most' },
    { value: 'fable', resolvedModel: 'f', displayName: 'Fable', description: 'For hard' },
  ]
  const kept: string[] = []
  const save = (agent: string, model: string) => (kept.push(`${agent}:${model}`), true)
  const { registry, session, launched, route } = await board({
    ask: async () => claude_listed(models),
    save,
    settings: () => '',
  })
  const get = (local: boolean) =>
    route(new Request(`http://mac.local/api/whiteboard/agent/models?session=${session}`), local)

  // Only the Mac and its paired devices are told; they are told what Claude Code lists.
  expect((await get(false)).status).toBe(403)
  expect(await (await get(true)).json()).toMatchObject({
    code: 'models',
    thinkers: {
      Claude: {
        models: [
          { id: 'opus', name: 'Opus', about: 'For most' },
          { id: 'fable', name: 'Fable', about: 'For hard' },
        ],
        chosen: 'opus',
      },
    },
  })

  // A model it does not offer, or no model's name at all, starts nothing.
  const start = (body: object) => route(post('agent/start', session, body), true)
  for (const model of ['gpt-9', '--dangerously-skip-permissions', 7]) {
    const refused = await start({ agent: 'Claude', model })
    expect(refused.status).toBe(400)
    expect((await refused.json()).code).toBe('unknown_model')
  }
  expect(launched).toEqual([])

  // One it offers starts the agent with it, and is kept for its next start.
  expect((await start({ agent: 'Claude', model: 'fable' })).status).toBe(200)
  expect(launched).toEqual([`${session}:Claude@fable`])
  expect(kept).toEqual(['Claude:fable'])
  registry.close()
})

test('a start whose host ends, or that takes too long, is no longer shown', async () => {
  const { advance, registry, session, route, chat, end } = await board()
  await route(post('agent/start', session, { agent: 'Claude' }), true)
  end()
  await Bun.sleep(0)
  expect(await chat()).not.toHaveProperty('starting')

  await route(post('agent/start', session, { agent: 'Claude' }), true)
  expect(await chat()).toMatchObject({ starting: 'Claude' })
  advance(121_000)
  expect(await chat()).not.toHaveProperty('starting')
  registry.close()
})

test('a paired device may end an agent; the agent leaves and what it said stays', async () => {
  const { advance, registry, session, devices, route, chat } = await board()
  expect(typeof registry.change_members(key, session, 'Quill')).toBe('object')

  // A code from the Mac pairs one device, within its minutes: its browser, and the icon saved
  // from it, which keeps its own storage. A few times, then it is spent.
  const code = devices.code()
  expect(devices.pair(code.replace(/.$/, code.endsWith('0') ? '1' : '0'))).toBeNull()
  const token = devices.pair(code)!
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  const icon = devices.pair(code)!
  expect(icon).toMatch(/^[0-9a-f]{64}$/)
  expect(icon).not.toBe(token)
  for (let pairs = 2; pairs < code_pairs_max; pairs++) {
    expect(devices.pair(code)).not.toBeNull()
  }
  expect(devices.pair(code)).toBeNull()
  const late = devices.code()
  advance(device_code_ms)
  expect(devices.pair(late)).toBeNull()

  const ending = (headers = {}) =>
    route(post('agent/end', session, { agent: 'Quill' }, headers), false)
  expect((await ending({ 'x-board-device': 'f'.repeat(64) })).status).toBe(403)
  expect(registry.members(session).map((m) => m.label)).toEqual(['Quill'])
  expect((await ending({ 'x-board-device': token })).status).toBe(200)
  expect(registry.members(session)).toEqual([])
  expect(await chat()).toMatchObject({ startable: ['Claude'] })
  expect((await ending({ 'x-board-device': token })).status).toBe(404)
  registry.close()
})

test('device codes come only from the Mac with its key; its pairings spend the code', async () => {
  await board()
  const asked = (headers = {}) => new Request('http://mac.local/api/devices/code', { headers })
  expect(device_code_route(asked(), false, false).status).toBe(403)
  expect(device_code_route(asked({ 'x-board-device': 'f'.repeat(64) }), false, false).status).toBe(
    403,
  )
  const { code } = await device_code_route(asked(), true, false).json()
  const pair = (body: object) => {
    const text = JSON.stringify(body)
    const headers = { 'content-type': 'application/json', 'content-length': `${text.length}` }
    const url = 'http://mac.local/api/devices/pair'
    const request = new Request(url, { method: 'POST', body: text, headers })
    return device_pair_route(request, false, false)
  }
  expect((await pair({ code: 'nope' })).status).toBe(403)
  const { token } = await (await pair({ code })).json()
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  for (let pairs = 1; pairs < code_pairs_max; pairs++) {
    expect((await pair({ code })).status).toBe(200)
  }
  expect((await pair({ code })).status).toBe(403)
})

test('the paired devices are kept across a restart, and only their digests are', () => {
  const disk = new SimulatedDisk()
  const devices = Devices.open(disk)
  const token = devices.pair(devices.code())!
  const kept = new TextDecoder().decode(disk.read('devices.registry')!)
  expect(kept).not.toContain(token)
  expect(Devices.open(disk).paired(token)).toBe(true)
  expect(Devices.open(disk).paired('0'.repeat(64))).toBe(false)
})

test('the agents file names each agent, its command, how it asks and where it works', () => {
  expect(agents_parse('')).toEqual([])
  expect(
    agents_parse(
      '[Claude]\nstart = "claude"\npermissions = "never-ask"\nfolder = "/w"\ndesk = "haiku"',
    ),
  ).toEqual([
    { name: 'Claude', start: 'claude', permissions: 'never-ask', folder: '/w', notes: 'haiku' },
  ])
  expect(agents_parse('[Claude]\nstart = "claude"')).toEqual([
    { name: 'Claude', start: 'claude', permissions: 'ask', folder: '~' },
  ])
  for (const bad of [
    '[Claude]\npermissions = "ask"',
    '[Claude]\nstart = "claude"\npermissions = "sometimes"',
    '[Claude]\nstart = "claude"\nfolder = "relative"',
    '["-x"]\nstart = "claude"',
    'not toml [',
  ]) {
    expect(agents_parse(bad)).toHaveProperty('error')
  }
})

test('an agent works with its model: Claude Code told with --model, Codex in its thread', () => {
  const agents = agents_parse(
    '[Claude]\nstart = "claude"\nmodel = "fable"\n' +
      '[ChatGPT]\nstart = "codex"\nmodel = "gpt-6.2-astra"',
  ) as AgentConfig[]
  expect(agents.map((agent) => agent.model)).toEqual(['fable', 'gpt-6.2-astra'])
  const argv = claude_argv(agents[0]!, 'board')
  expect(argv.slice(argv.indexOf('--model'), argv.indexOf('--model') + 2)).toEqual([
    '--model',
    'fable',
  ])
  expect(claude_argv({ ...agents[0]!, model: undefined }, 'board')).not.toContain('--model')
  expect(claude_argv(agents[0]!, 'board')).not.toContain('--effort')
  const high = claude_argv({ ...agents[0]!, effort: 'high' }, 'board')
  expect(high[high.indexOf('--effort') + 1]).toBe('high')
  expect(codex_thread({ ...agents[1]!, effort: 'xhigh' }, 'board')).toMatchObject({
    model: 'gpt-6.2-astra', effort: 'xhigh',
  })
  expect(codex_thread(agents[1]!, 'board')).toMatchObject({ model: 'gpt-6.2-astra' })
  expect(new CodexBridge(codex_thread(agents[1]!, 'board')).open()[2]).toContain(
    '"model":"gpt-6.2-astra"',
  )
  for (const bad of ['-x', 'Fable', 'a b', '']) {
    expect(agents_parse(`[Claude]\nstart = "claude"\nmodel = "${bad}"`)).toHaveProperty('error')
  }
})

test('variables are let through to an agent by name, and only by name', () => {
  const claude = '[Claude]\nstart = "claude"\n'
  expect(agents_parse(`${claude}env = ["ANTHROPIC_API_KEY"]`))
    .toMatchObject([{ env: ['ANTHROPIC_API_KEY'] }])
  for (const bad of ['"ANTHROPIC_API_KEY"', '["A=b"]', '["sk-1"]', '[1]']) {
    expect(agents_parse(`${claude}env = ${bad}`)).toHaveProperty('error')
  }
})

test("a model chosen on a board is kept in the agent's own table, the rest as written", () => {
  const file = [
    '# The agents you can start from a board.',
    '',
    '[Claude]',
    'start = "claude"',
    'desk = "haiku"   # answers quick questions',
    '',
    '["My Codex"]',
    'start = "codex"',
    'model = "gpt-6.2-sol"',
    '',
  ].join('\n')
  const claude_set = agents_model_set(file, 'Claude', 'fable')!
  expect(claude_set.split('\n')).toEqual([
    '# The agents you can start from a board.',
    '',
    '[Claude]',
    'start = "claude"',
    'desk = "haiku"   # answers quick questions',
    'model = "fable"   # does the work; chosen on a board',
    '',
    '["My Codex"]',
    'start = "codex"',
    'model = "gpt-6.2-sol"',
    '',
  ])
  const codex_set = agents_model_set(claude_set, 'My Codex', 'gpt-6.2-astra')!
  expect(agents_parse(codex_set)).toMatchObject([
    { name: 'Claude', model: 'fable', notes: 'haiku' },
    { name: 'My Codex', model: 'gpt-6.2-astra' },
  ])
  expect(codex_set).not.toContain('gpt-6.2-sol')

  // A file whose agent has no table of its own, or no such agent, is left as it is.
  expect(agents_model_set('Claude.start = "claude"', 'Claude', 'fable')).toBeNull()
  expect(agents_model_set(file, 'Gemini', 'fable')).toBeNull()

  // Saved, the file is whole and keeps who may read it; a file not there is not made.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-model-'))
  const agents = path.join(folder, 'agents.toml')
  fs.writeFileSync(agents, file, { mode: 0o600 })
  expect(agents_model_save('Claude', 'fable', agents)).toBe(true)
  expect(fs.readFileSync(agents, 'utf8')).toBe(claude_set)
  expect(fs.statSync(agents).mode & 0o777).toBe(0o600)
  expect(fs.readdirSync(folder)).toEqual(['agents.toml'])
  expect(agents_model_save('Claude', 'fable', path.join(folder, 'none.toml'))).toBe(false)
  fs.rmSync(folder, { recursive: true, force: true })
})

test('an agent started with codex is ChatGPT, through its app server, asking as set up', () => {
  const agents = agents_parse(
    '[Claude]\nstart = "claude"\n[ChatGPT]\nstart = "/opt/bin/codex -c x=1"\nfolder = "/w"',
  ) as AgentConfig[]
  expect(agents.map(agent_speaks)).toEqual(['claude', 'codex'])
  const chatgpt = agents[1]!
  expect(codex_argv(chatgpt)).toEqual(['/opt/bin/codex', '-c', 'x=1', 'app-server'])
  expect(codex_thread(chatgpt, 'board')).toEqual({
    cwd: '/w',
    instructions: 'board',
    approval: 'untrusted',
    sandbox: 'workspace-write',
  })
  // Auto is Codex's own reviewer, as --approve-for-me: the safe steps go ahead unasked.
  const auto = { ...chatgpt, permissions: 'auto' as const }
  expect(codex_thread(auto, 'board')).toMatchObject({
    approval: 'on-request',
    sandbox: 'workspace-write',
    reviewer: 'auto_review',
  })
  expect(new CodexBridge(codex_thread(auto, 'board')).open()[2]).toContain(
    '"approvalsReviewer":"auto_review"',
  )
  expect(new CodexBridge(codex_thread(chatgpt, 'board')).open()[2]).not.toContain('Reviewer')
  const never = { ...chatgpt, permissions: 'never-ask' as const }
  expect(codex_thread(never, 'board')).toMatchObject({
    approval: 'never',
    sandbox: 'danger-full-access',
  })
  expect(agent_speaks({ ...chatgpt, start: 'bun fake_codex.ts' })).toBe('claude')
})

test('install writes ChatGPT beside Claude when Codex is here, each hearing with the ear', () => {
  const ear = '/r/tools/hear.py'
  const both = agents_parse(agents_default('ask', '~/w', { codex: true, transcriber: ear }))
  expect(both).toMatchObject([
    {
      name: 'Claude',
      start: 'claude',
      permissions: 'ask',
      transcriber: ear,
      notes: 'haiku',
      drawer: 'sonnet',
    },
    { name: 'ChatGPT', start: 'codex', permissions: 'ask', folder: '~/w', transcriber: ear },
  ])
  const alone = agents_parse(agents_default('auto', '~', { codex: false, transcriber: null }))
  expect(alone).toEqual([
    {
      name: 'Claude',
      start: 'claude',
      permissions: 'auto',
      folder: '~',
      notes: 'haiku',
      drawer: 'sonnet',
    },
  ])
})

test("an agent may use its board's folder beside its own; page notes run without tools", () => {
  const [claude] = agents_parse('[Claude]\nstart = "claude"\ndesk = "haiku"') as AgentConfig[]
  const argv = claude_argv(claude!, 'board', ['/b/Mechanics (acc4ecca1f00000c)', '/b/parts'])
  const added = argv.flatMap((word, at) => (argv[at - 1] === '--add-dir' ? [word] : []))
  expect(added).toEqual(['/b/Mechanics (acc4ecca1f00000c)', '/b/parts'])
  expect(argv.at(-2)).toBe('--append-system-prompt')
  const notes = note_argv(claude!)
  expect(tidy_argv(claude!)).toEqual(notes)
  const tools = notes.indexOf('--tools')
  expect(notes.slice(tools, tools + 2)).toEqual(['--tools', ''])
  expect(notes).toContain('--no-session-persistence')
  expect(notes).not.toContain('--dangerously-skip-permissions')
  expect(codex_thread({ ...claude!, start: 'codex' }, 'board', '/b/Tempo')).toMatchObject({
    cwd: '/b/Tempo',
  })
})

test("a drawer is the agent's command on a small model, with the tools drawing takes", () => {
  const agents = agents_parse('[Claude]\nstart = "claude"\ndesk = "haiku"\ndrawer = "haiku"\n')
  expect(agents).toMatchObject([{ drawer: 'haiku', permissions: 'ask' }])
  const [agent] = agents as AgentConfig[]
  const argv = drawer_argv(agent!, 'SYSTEM', ['/b/parts'])
  const at = (flag: string) => argv[argv.indexOf(flag) + 1]
  expect(at('--model')).toBe('haiku')
  expect(at('--tools')).toBe('Bash,Read,Write,Edit,Glob,Grep')
  expect(at('--add-dir')).toBe('/b/parts')
  expect(at('--permission-prompt-tool')).toBe('stdio')
  expect(argv).toContain('--strict-mcp-config')
  expect(argv).toContain('--no-session-persistence')
  expect(argv).not.toContain('--dangerously-skip-permissions')
  expect(argv.slice(-2)).toEqual(['--append-system-prompt', 'SYSTEM'])
  const free = drawer_argv({ ...agent!, permissions: 'never-ask' }, 'SYSTEM')
  expect(free).toContain('--dangerously-skip-permissions')
  expect(agents_parse('[Claude]\nstart = "claude"\ndrawer = 3\n')).toMatchObject({
    error: '[Claude] drawer is the name of a model, such as "sonnet".',
  })

  const codex = { ...agent!, start: 'codex', permissions: 'never-ask' as const, drawer: 'gpt-low' }
  expect(codex_drawer_thread(codex, 'DRAWER', '/b/Board')).toMatchObject({
    cwd: '/b/Board',
    instructions: 'DRAWER',
    model: 'gpt-low',
    effort: 'low',
    approval: 'never',
    sandbox: 'danger-full-access',
    ephemeral: true,
  })

  const agy: AgentConfig = {
    name: 'Antigravity',
    start: 'agy',
    permissions: 'never-ask',
    folder: '/b/Board',
    drawer: 'gemini-draw',
  }
  const draw_args = agy_drawer_argv(agy)
  expect(draw_args[draw_args.indexOf('--model') + 1]).toBe('gemini-draw')
  expect(draw_args).toContain('--dangerously-skip-permissions')
})

// The level a working agent thinks at is changed from the chat, for its next message: only to a
// level its model offers, only from a device with the power, and let go once the agent takes it.
test('a level chosen for an agent at work waits for it, and is let go once taken', async () => {
  const listed = claude_listed([{ value: 'opus', supportedEffortLevels: ['low', 'high'] }])
  const { registry, session, route, chat } = await board({
    ask: async () => listed,
    save: () => true,
    settings: () => '',
    thinking: () => true,
  })
  const fern = member_joined(registry, session, 'Fern')
  const report = (body: object) =>
    thinking_report_route(post('thinking', session, body), registry, session, fern.id)
  const want = (effort: unknown, local = true) =>
    route(post('agent/thinking', session, { member: fern.id, effort }), local)

  // The models are asked of the program once, and kept.
  await route(new Request('http://mac.local/api/whiteboard/agent/models?session=' + session), true)
  expect((await report({ agent: 'Claude', model: 'opus', effort: 'low' })).status).toBe(200)
  expect((await report({ agent: 'Nobody' })).status).toBe(400)
  expect((await chat()).thinking[fern.id]).toEqual({ efforts: ['low', 'high'], effort: 'low' })
  expect(thinking_wanted(session, fern.id)).toBeUndefined()

  expect((await want('high', false)).status).toBe(403)
  expect((await want('ultra')).status).toBe(400)
  expect((await want('high')).status).toBe(200)
  expect((await chat()).thinking[fern.id]).toMatchObject({ effort: 'low', wanted: 'high' })
  expect(thinking_wanted(session, fern.id)).toEqual({ model: 'opus', effort: 'high' })

  // The agent takes it on its next message, and says so: nothing waits any longer.
  expect((await report({ agent: 'Claude', model: 'opus', effort: 'high' })).status).toBe(200)
  expect((await chat()).thinking[fern.id]).toEqual({ efforts: ['low', 'high'], effort: 'high' })
  expect(thinking_wanted(session, fern.id)).toBeUndefined()
  registry.close()
})

// How much a working agent has left, as its host says, is shown in the chat, only whole.
test("an agent's gauges reach the chat", async () => {
  const { registry, session, chat } = await board()
  const fern = member_joined(registry, session, 'Fern')
  const report = (body: object) =>
    gauges_report_route(post('gauges', session, body), registry, session, fern.id)
  const gauges = { model: 'claude-opus-5-5', memory: 62, plan: { left: 41, whole_at_ms: 1 } }

  // Every agent has its sheet, before its host has said anything.
  expect((await chat()).gauges).toEqual({ [fern.id]: {} })
  expect((await report({ memory: 140 })).status).toBe(400)
  expect((await report(gauges)).status).toBe(200)
  expect((await chat()).gauges).toEqual({ [fern.id]: gauges })
  registry.close()
})

// What an agent at work said of itself is kept: a board that restarts shows its sheet whole at
// once, not when the agent next speaks; and a kept file that cannot be read is only forgotten.
test("an agent's model, level and gauges outlive a board that restarts", async () => {
  let text: string | null = null
  const kept = { read: () => text, write: (said: string) => (text = said) }
  const models: Models = {
    ask: async () => claude_listed([{ value: 'opus', supportedEffortLevels: ['low', 'high'] }]),
    save: () => true,
    settings: () => '',
    thinking: () => true,
    kept,
  }
  const { registry, session, route, chat } = await board(models)
  const fern = member_joined(registry, session, 'Fern')
  const gauges = { model: 'claude-opus-5-5', memory: 62, plan: { left: 41, whole_at_ms: 1 } }
  await route(new Request('http://mac.local/api/whiteboard/agent/models?session=' + session), true)
  const thinking = post('thinking', session, { agent: 'Claude', model: 'opus', effort: 'low' })
  expect((await thinking_report_route(thinking, registry, session, fern.id)).status).toBe(200)
  const told = post('gauges', session, gauges)
  expect((await gauges_report_route(told, registry, session, fern.id)).status).toBe(200)
  const before = await chat()

  // The board restarts: what it held in memory is gone, and read back from what was kept.
  agents_serve(Devices.open(new SimulatedDisk()), undefined, () => [claude], models)
  await route(new Request('http://mac.local/api/whiteboard/agent/models?session=' + session), true)
  const after = await chat()
  expect(after.gauges).toEqual({ [fern.id]: gauges })
  expect(after.thinking).toEqual(before.thinking)
  expect(after.thinking[fern.id]).toMatchObject({ effort: 'low' })

  text = '{ not kept whole'
  agents_serve(Devices.open(new SimulatedDisk()), undefined, () => [claude], models)
  expect((await chat()).gauges).toEqual({ [fern.id]: {} })
  registry.close()
})
