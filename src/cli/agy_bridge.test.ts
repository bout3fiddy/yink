import { expect, test } from 'bun:test'
import { HostCore, type HostAction } from './agent_host_core'
import { AgyBridge, agy_quota, restarted_note } from './agy_bridge'
import { gauges_line, gauges_of, type GaugesRead } from '../shared/agent_gauges'
import { agent_speaks, agents_default, agents_parse, agy_argv } from '../server/agents_config'

const user = (uuid: string, text: string) =>
  JSON.stringify({ type: 'user', uuid, message: { content: [{ type: 'text', text }] } })

test('a message goes to agy told of the board once, and is replayed to the host', () => {
  const bridge = new AgyBridge('You are on a board.')
  const first = bridge.host(user('u1', 'hello'))
  expect(first.host).toEqual([{ type: 'user', isReplay: true, uuid: 'u1' }])
  const sent = JSON.parse(first.agy[0]!)
  expect(sent.event).toBe('user')
  expect(sent.message.content[0].text).toBe('You are on a board.\n\nhello')
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } }).agy).toEqual([])
  const second = JSON.parse(bridge.host(user('u2', 'again')).agy[0]!)
  expect(second.message.content[0].text).toBe('again')
})

test('stop is an interrupt, and agy answers a turn with a result', () => {
  const bridge = new AgyBridge('x')
  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r' })).interrupt).toBe(
    true,
  )
  expect(bridge.agy({ event: 'init', conversation_id: 'c' })).toEqual({ host: [], agy: [] })
  const step = (step_update: object) => bridge.agy({ event: 'step_update', step_update }).host
  expect(step({ step_index: 1, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command' }))
    .toEqual([
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'agy-1', name: 'Bash', input: {} }] },
      },
    ])
  const done = { step_index: 1, step_type: 'tool', state: 'DONE', tool_name: 'run_command' }
  expect(step(done)).toEqual([
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'agy-1', content: '' }] },
    },
  ])
  step({ step_index: 2, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Do' })
  step({ step_index: 2, step_type: 'agent_response', state: 'DONE', text_delta: 'ne' })
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } })).toEqual({
    host: [{ type: 'result', subtype: 'success', is_error: false, result: 'Done' }],
    agy: [],
  })
  expect(
    bridge.agy({ event: 'result', result: { status: 'ERROR', error: { message: 'no login' } } }),
  ).toEqual({
    host: [{ type: 'result', subtype: 'error', is_error: true, result: 'no login' }],
    agy: [],
  })
})

test('mid-turn messages wait for their own turn so attachments stay open and replies align', () => {
  let ids = 0
  const host = new HostCore(() => `u${++ids}`)
  const bridge = new AgyBridge('board')
  const acks: Extract<HostAction, { kind: 'ack' }>[] = []
  const to_agy: string[] = []

  const drive = (actions: HostAction[]) => {
    for (const action of actions) {
      if (action.kind === 'ack') acks.push(action)
      if (action.kind !== 'write') continue

      const bridged = bridge.host(action.line)
      to_agy.push(...bridged.agy)
      for (const message of bridged.host) drive(host.claude(message))
    }
  }
  const finish = (response: string) => {
    const bridged = bridge.agy({ event: 'result', result: { status: 'SUCCESS', response } })
    to_agy.push(...bridged.agy)
    for (const message of bridged.host) drive(host.claude(message))
  }

  drive(host.request({ id: 'req1', state: 'queued', text: 'first' }))
  drive(host.request({ id: 'req2', state: 'queued', text: 'second', crop: { bytes: 42 } }))
  drive(host.request({ id: 'req3', state: 'queued', text: 'third' }))

  expect(to_agy).toHaveLength(1)
  expect(acks).toEqual([
    { kind: 'ack', id: 'req1', state: 'received' },
    { kind: 'ack', id: 'req1', state: 'working', turn: { id: 'req1', part: 'active' } },
    { kind: 'ack', id: 'req2', state: 'received' },
    { kind: 'ack', id: 'req3', state: 'received' },
  ])

  acks.length = 0
  finish('Answer 1')
  expect(to_agy).toHaveLength(2)
  expect(acks).toEqual([
    {
      kind: 'ack', id: 'req1', state: 'updated', message: 'Answer 1',
      turn: { id: 'req1', part: 'answer' },
    },
    { kind: 'ack', id: 'req2', state: 'working', turn: { id: 'req2', part: 'active' } },
  ])

  acks.length = 0
  finish('Answer 2')
  expect(to_agy).toHaveLength(3)
  expect(acks).toEqual([
    {
      kind: 'ack', id: 'req2', state: 'updated', message: 'Answer 2',
      turn: { id: 'req2', part: 'answer' },
    },
    { kind: 'ack', id: 'req3', state: 'working', turn: { id: 'req3', part: 'active' } },
  ])

  acks.length = 0
  finish('Answer 3')
  expect(acks).toEqual([
    {
      kind: 'ack', id: 'req3', state: 'updated', message: 'Answer 3',
      turn: { id: 'req3', part: 'answer' },
    },
  ])
  expect(host.busy()).toBe(false)
})

test('queued messages wait across Stop until the restarted agy process resumes', () => {
  const bridge = new AgyBridge('x')
  expect(bridge.host(user('u1', 'first')).agy).toHaveLength(1)
  expect(bridge.host(user('u2', 'second'))).toEqual({ host: [], agy: [] })

  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r' })).interrupt).toBe(
    true,
  )
  const ended = bridge.agy({ event: 'result', result: { status: 'ERROR', error: 'interrupted' } })
  expect(ended).toEqual({
    host: [{ type: 'result', subtype: 'error', is_error: true, result: 'interrupted' }],
    agy: [],
  })

  expect(bridge.host(user('u3', 'third'))).toEqual({ host: [], agy: [] })

  const resumed = bridge.resumed()
  expect(resumed.host).toEqual([{ type: 'user', isReplay: true, uuid: 'u2' }])
  expect(JSON.parse(resumed.agy[0]!).message.content[0].text).toBe('second')

  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r2' })).interrupt).toBe(
    true,
  )
  const fast_exit = bridge.resumed()
  expect(fast_exit.host).toEqual([
    { type: 'result', subtype: 'error', is_error: true, result: 'interrupted' },
    { type: 'user', isReplay: true, uuid: 'u3' },
  ])
  expect(JSON.parse(fast_exit.agy[0]!).message.content[0].text).toBe('third')
})

test('agy is chosen by its program and asks as set', () => {
  const agents = agents_parse(
    agents_default('auto', '~/w', { codex: false, agy: true, transcriber: null }),
  )
  expect(Array.isArray(agents)).toBe(true)
  const agy = (agents as { name: string }[]).find((a) => a.name === 'Antigravity') as never
  expect(agent_speaks(agy)).toBe('agy')
  expect(agy_argv(agy)).toEqual([
    'agy', '--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'auto',
  ])
  expect(agy_argv({ ...(agy as object), permissions: 'never-ask', model: 'm' } as never)).toContain(
    '--dangerously-skip-permissions',
  )
})

test('the models agy lists are offered, the first as its own', async () => {
  const { agy_listed } = await import('../server/agent_models')
  const text = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  ].join('\n')
  const listed = agy_listed(text)
  expect(listed?.usual).toBe('gemini-4-neon-high')
  const names = listed?.models.map((m) => m.name)
  expect(names).toEqual(['Gemini 4 Neon (High)', 'Claude Opus 5.5 (Low)'])
  expect(agy_listed('Fetching available models...\n')).toBeNull()
})

const agy_tool = (step_index: number, state: string) => ({
  event: 'step_update',
  step_update: { step_index, step_type: 'tool', state, tool_name: 'run_command' },
})

test('a message mid-work pauses agy between steps and goes in ahead of the work', () => {
  const bridge = new AgyBridge('x')
  bridge.agy({ event: 'init', conversation_id: 'c' })
  bridge.host(user('u1', 'work'))
  bridge.agy(agy_tool(1, 'ACTIVE'))
  bridge.agy(agy_tool(2, 'ACTIVE'))
  expect(bridge.host(user('u2', 'your goal?')).interrupt).toBeUndefined()
  expect(bridge.waiting()).toBe(true)
  expect(bridge.agy(agy_tool(1, 'DONE')).interrupt).toBeUndefined()
  expect(bridge.agy(agy_tool(2, 'DONE')).interrupt).toBe(true)
  const cut = { event: 'result', result: { status: 'ERROR', error: 'interrupted' } }
  expect(bridge.agy(cut)).toEqual({ host: [], agy: [] })

  const resumed = bridge.resumed()
  expect(resumed.host).toEqual([{ type: 'user', isReplay: true, uuid: 'u2' }])
  expect(resumed.agy).toHaveLength(1)
  const text = JSON.parse(resumed.agy[0]!).message.content[0].text
  expect(text).toBe(`your goal?\n\n${restarted_note}`)

  const answered = { step_index: 3, step_type: 'agent_response', text_delta: 'The build.' }
  bridge.agy({ event: 'step_update', step_update: answered })
  expect(bridge.agy(agy_tool(4, 'ACTIVE')).host[0]).toEqual({ type: 'said', text: 'The build.' })
})

test('agy ending by itself first answers its work, and the message has a turn of its own', () => {
  const bridge = new AgyBridge('x')
  bridge.agy({ event: 'init', conversation_id: 'c' })
  bridge.host(user('u1', 'work'))
  bridge.host(user('u2', 'your goal?'))
  expect(bridge.steer().interrupt).toBe(true)
  const done = bridge.agy({ event: 'result', result: { status: 'SUCCESS', response: 'Built.' } })
  expect(done.host).toMatchObject([{ type: 'result', subtype: 'success', result: 'Built.' }])
  const next = bridge.resumed()
  expect(next.host).toEqual([{ type: 'user', isReplay: true, uuid: 'u2' }])
  expect(JSON.parse(next.agy[0]!).message.content[0].text).toBe('your goal?')
})

test('agy with helpers at work is not paused, for a pause would end them', () => {
  const bridge = new AgyBridge('x')
  bridge.agy({ event: 'init', conversation_id: 'c' })
  bridge.host(user('u1', 'work'))
  const subagents = [{ conversation_id: 'h', role: 'Look' }]
  const step_update = { step_index: 1, step_type: 'subagent', subagent_info: { subagents } }
  bridge.agy({ event: 'step_update', step_update })
  bridge.host(user('u2', 'your goal?'))
  expect(bridge.steer().interrupt).toBeUndefined()
  expect(bridge.waiting()).toBe(true)
})

test('Stop restarts agy in its conversation and runs queued work there', async () => {
  const { spawn } = await import('node:child_process')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { agy_engine } = await import('./agent_host')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-agy-'))
  const program = path.join(dir, 'fake_agy.ts')
  const result = (extra: object) =>
    `console.log(JSON.stringify({ event: 'result', result: ${JSON.stringify(extra)} }))`
  fs.writeFileSync(
    program,
    [
      `const again = process.argv.includes('--conversation')`,
      `console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-1' }))`,
      `process.on('SIGINT', () => {`,
      result({ status: 'ERROR', error: 'interrupted' }),
      `process.exit(1) })`,
      `process.stdin.on('data', (chunk) => {`,
      `  const text = JSON.parse(String(chunk).trim()).message.content[0].text`,
      `  if (!again) return`,
      `  const out = { status: 'SUCCESS', response: 'restarted:' + text }`,
      `  console.log(JSON.stringify({ event: 'result', result: out }))`,
      `})`,
      `setInterval(() => {}, 1000)`,
    ].join('\n'),
  )
  const argv = ['bun', program]
  const options = { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] as ['pipe', 'pipe', 'ignore'] }
  const read: Record<string, unknown>[] = []
  const gone: (number | null)[] = []
  const first = spawn(argv[0]!, argv.slice(1), { ...options, detached: true })
  const engine = agy_engine(first, new AgyBridge('x'), {
    argv,
    cwd: dir,
    log_fd: 'ignore' as never,
    env: process.env,
    read: (m) => read.push(m),
    log: () => {},
  })
  engine.exits((code) => gone.push(code))
  const waited = async (until: () => boolean) => {
    for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 50))
  }
  await new Promise((r) => setTimeout(r, 400))
  engine.write(user('u1', 'hang'))
  engine.write(user('u2', 'queued'))
  engine.write(JSON.stringify({ type: 'control_request', request_id: 'r' }))
  await waited(() => engine.process !== first && read.some((m) => m.result === 'restarted:queued'))
  expect(engine.process).not.toBe(first)
  expect(gone).toEqual([])
  expect(read.filter((m) => m.subtype === 'error')).toHaveLength(1)
  expect(read.some((m) => m.result === 'restarted:queued')).toBe(true)
  process.kill(-engine.process.pid!, 'SIGTERM')
  await waited(() => gone.length > 0)
  expect(gone.length).toBe(1)
})

test('more than a line written before a step is a message of its own, not said again', () => {
  const bridge = new AgyBridge('x')
  const step = (step_update: object) => bridge.agy({ event: 'step_update', step_update }).host
  const said = (index: number, text_delta: string) =>
    step({ step_index: index, step_type: 'agent_response', state: 'DONE', text_delta })
  const tool = (index: number) =>
    step({ step_index: index, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command' })
  const long = 'Tests pass.\n\nMerging once the gate is green.'

  expect(tool(1)).toHaveLength(1)
  said(2, long)
  const merged = tool(3)
  expect(merged[0]).toEqual({ type: 'said', text: long })
  expect(merged[1]).toMatchObject({ type: 'assistant' })
  said(4, '\n\nMerged to main.')
  const response = `${long}\n\nMerged to main.`
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS', response } }).host).toEqual([
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Merged to main.',
    },
  ])

  said(5, long)
  expect(tool(6)[0]).toEqual({ type: 'said', text: long })
})

test('resuming a hibernated agy conversation omits instructions and keeps its id', () => {
  const bridge = new AgyBridge(null, 'conv-saved-1')
  expect(bridge.conversation()).toBe('conv-saved-1')
  const sent = bridge.host(user('u-wake', 'welcome back'))
  expect(JSON.parse(sent.agy[0]!)).toEqual({
    event: 'user',
    message: { content: [{ type: 'text', text: 'welcome back' }] },
  })
})

test('a short line before a tool is that step; the answer is only what follows the last', () => {
  const host = new HostCore(() => 'u1')
  const bridge = new AgyBridge('board')
  const acks: Extract<HostAction, { kind: 'ack' }>[] = []
  const feed = (messages: readonly Record<string, unknown>[]) => {
    for (const message of messages) {
      for (const action of host.claude(message)) if (action.kind === 'ack') acks.push(action)
    }
  }
  for (const action of host.request({ id: 'r1', state: 'queued', text: 'audit' })) {
    if (action.kind === 'write') feed(bridge.host(action.line).host)
  }
  const step = (step_update: object) => feed(bridge.agy({ event: 'step_update', step_update }).host)
  const wrote = (step_index: number, text_delta: string) =>
    step({ step_index, step_type: 'agent_response', text_delta })
  const used = (step_index: number, tool_name: string, parameters: object) =>
    step({
      step_index,
      step_type: 'tool',
      tool_name,
      tool_info: { parameters },
    })
  const lines = Array.from({ length: 20 }, (_, n) => `Reading file ${n}.`)
  lines.forEach((line, n) => {
    wrote(2 * n, `${line}\n`)
    used(2 * n + 1, 'read_file', { Path: `/x/${n}.ts` })
  })
  used(50, 'run_command', { CommandLine: 'echo hi' })
  used(51, 'update_steps', {})
  wrote(52, 'The report.')
  const response = [...lines, 'The report.'].join('\n')
  feed(bridge.agy({ event: 'result', result: { status: 'SUCCESS', response } }).host)

  expect(acks.filter((ack) => ack.said !== undefined)).toEqual([])
  const steps = acks.filter((ack) => ack.state === 'working').map((ack) => ack.message)
  expect(steps).toContain('Reading file 0.')
  expect(steps).toContain('Running `echo hi`')
  expect(acks.at(-1)).toMatchObject({
    state: 'updated',
    message: 'The report.',
  })
})

test("agy's helpers are a step, and listed to the host until its turn ends", () => {
  const bridge = new AgyBridge('x')
  bridge.host(user('u1', 'count'))
  const helper = {
    type_name: 'self',
    role: 'Shell Command Helper',
    initial_prompt: 'Run the shell command',
    conversation_id: 'e5953e88-ed57-40d8-b021-eb733dbcdaf9',
  }
  const step = (state: string) =>
    bridge.agy({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state,
        step_type: 'subagent',
        tool_name: 'invoke_subagent',
        subagent_info: { subagents: [helper] },
      },
    }).host
  const begun = step('ACTIVE')
  expect(begun[0]).toEqual({
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', name: 'Agent', input: { description: 'Shell Command Helper' } },
      ],
    },
  })
  expect(begun[1]).toMatchObject({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: [{ task_id: helper.conversation_id, description: 'Shell Command Helper' }],
  })
  expect(step('DONE')).toEqual([])
  const ended = bridge.agy({ event: 'result', result: { status: 'SUCCESS', response: '1441' } })
  expect(ended.host[0]).toEqual({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  expect(ended.host[1]).toMatchObject({ type: 'result', result: '1441' })
})

test("agy's model and plan reach the sheet as Claude Code says them", () => {
  const bridge = new AgyBridge(null)
  const init = { event: 'init', conversation_id: 'c', init: { model: 'gemini-4-neon-medium' } }
  expect(bridge.agy(init).host).toEqual([
    { type: 'system', subtype: 'init', model: 'gemini-4-neon-medium' },
  ])
  expect(bridge.conversation()).toBe('c')

  const bucket = (remaining_fraction: number, reset_time?: string) => ({
    remaining_fraction,
    ...(reset_time !== undefined && { reset_time }),
  })
  const said = {
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [bucket(0.75, '2026-12-20T08:45:49Z'), bucket(0.99, '2026-12-16T04:25:42Z')],
          },
          { name: 'Claude and GPT models', buckets: [bucket(1), bucket(1)] },
        ],
      },
    },
  }
  const line = agy_quota(said, 'gemini-4-neon-medium')
  const read: GaugesRead = {}
  gauges_line(read, line!)
  expect(gauges_of(read).plan).toEqual({
    left: 75,
    whole_at_ms: Date.parse('2026-12-20T08:45:49Z'),
  })
  expect(agy_quota(said, 'claude-opus-5-5')).toBeNull()
  expect(agy_quota({ nonsense: true }, undefined)).toBeNull()
})

test('a tool first reported done is closed in the host', () => {
  const bridge = new AgyBridge('x')
  bridge.host(user('u1', 'run'))
  const open = new Set<string>()
  for (const message of bridge.agy(agy_tool(1, 'DONE')).host) {
    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? (content as Record<string, unknown>[]) : []
    for (const block of blocks) {
      if (block.type === 'tool_use') open.add(String(block.id))
      if (block.type === 'tool_result') open.delete(String(block.tool_use_id))
    }
  }
  expect([...open]).toEqual([])
})

test('a helper announced after steering ends when the restarted agy runs again', () => {
  const bridge = new AgyBridge('x')
  bridge.agy({ event: 'init', conversation_id: 'c' })
  bridge.host(user('u1', 'work'))
  bridge.host(user('u2', 'question'))
  expect(bridge.steer().interrupt).toBe(true)

  const helper = {
    type_name: 'self',
    role: 'Shell Command Helper',
    initial_prompt: 'Run the shell command',
    conversation_id: 'h-1',
  }
  const started = bridge.agy({
    event: 'step_update',
    step_update: {
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'subagent',
      tool_name: 'invoke_subagent',
      subagent_info: { subagents: [helper] },
    },
  })
  const cut = bridge.agy({ event: 'result', result: { status: 'ERROR', error: 'interrupted' } })
  const resumed = bridge.resumed()
  const tasks = [...started.host, ...cut.host, ...resumed.host].filter(
    (message) => message.type === 'system' && message.subtype === 'background_tasks_changed',
  )
  expect(tasks.at(-1)?.tasks).toEqual([])

  bridge.host(user('u3', 'also this'))
  const next = bridge.agy({
    event: 'step_update',
    step_update: { step_index: 9, step_type: 'tool', state: 'DONE', tool_name: 'run_command' },
  })
  expect(next.interrupt).toBe(true)
})

test('a steered answer hands each queued request its own message and pictures', () => {
  const as_sent = /The request as the board sent it:\n\n(\{[^\n]*\})/
  const request_line = /^[^\n]+ says on the board \(request ([^)]+)\):/
  let ids = 0
  const host = new HostCore(() => `u${++ids}`)
  const bridge = new AgyBridge('board')
  const to_agy: string[] = []
  const drive = (actions: readonly HostAction[]): void => {
    for (const action of actions) {
      if (action.kind !== 'write') continue
      const bridged = bridge.host(action.line)
      to_agy.push(...bridged.agy)
      for (const message of bridged.host) drive(host.claude(message))
    }
  }
  const user_text = (line: string): string => {
    const event = JSON.parse(line) as { message: { content: { text: string }[] } }
    return event.message.content.map((part) => part.text).join('\n')
  }
  bridge.agy({ event: 'init', conversation_id: 'c' })
  const start = '019a0000-0000-7000-8000-000000000001'
  const words = '019a0000-0000-7000-8000-000000000002'
  const pictures = '019a0000-0000-7000-8000-000000000003'
  drive(host.request({ id: start, state: 'queued', text: 'start work', include_sketch: false }))
  bridge.agy({
    event: 'step_update',
    step_update: { step_index: 1, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command' },
  })
  drive(host.request({
    id: words, state: 'queued', text: 'answer in words', include_sketch: false,
  }))
  drive(host.request({
    id: pictures, state: 'queued', text: 'what is in the picture', crop: { bytes: 42 },
  }))
  const between = bridge.agy({
    event: 'step_update',
    step_update: { step_index: 1, step_type: 'tool', state: 'DONE', tool_name: 'run_command' },
  })
  expect(between.interrupt).toBe(true)
  bridge.agy({ event: 'result', result: { status: 'ERROR', error: 'interrupted' } })
  const resumed = bridge.resumed()
  to_agy.push(...resumed.agy)
  for (const message of resumed.host) drive(host.claude(message))
  const answered = bridge.agy({
    event: 'result', result: { status: 'SUCCESS', response: 'done' },
  })
  to_agy.push(...answered.agy)
  for (const message of answered.host) drive(host.claude(message))
  const handed = to_agy.slice(1).map((line) => {
    const text = user_text(line)
    const raw = as_sent.exec(text)?.[1]
    return {
      id: request_line.exec(text)?.[1],
      raw_id: raw === undefined ? null : (JSON.parse(raw) as { id?: unknown }).id,
    }
  })
  expect(handed).toHaveLength(2)
  for (const one of handed) {
    expect(one.id).not.toBeUndefined()
    expect(one.raw_id === null ? null : one.raw_id).toBe(one.raw_id === null ? null : one.id)
  }
  expect(user_text(to_agy[1]!)).not.toContain('what is in the picture')
  expect(user_text(to_agy[2]!)).toContain('what is in the picture')
})
