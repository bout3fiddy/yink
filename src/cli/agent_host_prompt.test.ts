import { afterAll, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  claude_argv, claude_told_anew,
  codex_thread,
  prompt_config_path,
  prompt_read,
  type AgentConfig,
} from '../server/agents_config'
import { host_system } from './agent_host'
import { AgyBridge } from './agy_bridge'
import { drawer_system, entity_said } from './drawer_port'
import { request_words } from './agent_host_core'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-prompt-'))
const config_before = process.env.XDG_CONFIG_HOME
const words = 'Answer in one line.\nNever push to main.'
const introduced =
  "These are the person's own standing instructions for every agent on every board:\n" + words
const agent = (start: string): AgentConfig => ({
  name: 'Agent',
  start,
  permissions: 'ask',
  folder: directory,
})

beforeAll(() => {
  process.env.XDG_CONFIG_HOME = directory
})

afterAll(() => {
  if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = config_before

  fs.rmSync(directory, { recursive: true })
})

test('the prompt is read from prompt.md beside the agents file, and is none when empty', () => {
  const file = prompt_config_path()
  expect(file).toBe(path.join(directory, 'tldraw-sync', 'prompt.md'))
  expect(prompt_read()).toBeNull()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, ' \n')
  expect(prompt_read()).toBeNull()
  fs.writeFileSync(file, `${words}\n`)
  expect(prompt_read()).toBe(words)
  fs.writeFileSync(file, 'a'.repeat(9000))
  expect(prompt_read()).toHaveLength(8000)
  fs.writeFileSync(file, `${words}\n`)
})

test('what an agent is told holds the prompt as its own paragraph, and nothing when none', () => {
  const told = host_system('/tmp/binding.json', null, directory, prompt_read())
  expect(told.split('\n\n')).toContain(introduced.split('\n\n')[0]!)
  expect(told).toContain(`\n\n${introduced}\n\n`)
  expect(told.startsWith(`${entity_said(null)} You are the thinker`)).toBe(true)

  const plain = host_system('/tmp/binding.json', null, directory, null)
  expect(plain).not.toContain('standing instructions')
  expect(told.replace(`${introduced}\n\n`, '')).toBe(plain)
})

test('Claude Code resumed is told what holds now, where it can be told anew', () => {
  const [first, resumed] = [undefined, 'a-session'].map((id) =>
    claude_argv(agent('claude'), 'now', [], id, true).join(' '))
  expect(first).not.toContain('--system-prompt-snapshot')
  expect(resumed).toContain('--resume a-session --system-prompt-snapshot off')
  expect(claude_argv(agent('claude'), 'now', [], 'a-session')).not.toContain('off')

  const can = ['2.1.267 (Claude Code)', '2.1.358', '2.2.0', '3.0.0']
  const cannot = ['2.1.266 (Claude Code)', '2.0.999', '1.9.300', '', 'unknown']
  expect(can.filter(claude_told_anew)).toEqual(can)
  expect(cannot.filter(claude_told_anew)).toEqual([])
})

test('Claude Code, Codex and agy are each told the prompt', () => {
  const told = host_system('/tmp/binding.json', null, directory, prompt_read())

  const argv = claude_argv(agent('claude'), told)
  expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain(introduced)

  expect(codex_thread(agent('codex'), told, directory).instructions).toContain(introduced)

  const agy = new AgyBridge(told)
  const content = [{ type: 'text', text: 'Hello' }]
  const user = { type: 'user', uuid: 'u1', message: { role: 'user', content } }
  const first = agy.host(JSON.stringify(user)).agy.join('\n')
  expect(first).toContain(JSON.stringify(introduced).slice(1, -1))
  expect(first).toContain('Hello')

  agy.agy({ event: 'result', result: { status: 'SUCCESS' } })
  const second = agy.host(JSON.stringify({ ...user, uuid: 'u2' })).agy.join('\n')
  expect(second).toContain('Hello')
  expect(second).not.toContain('standing instructions')
})

test('the thinker and the drawer are each told they are one agent, speaking as I', () => {
  expect(entity_said('Moss')).toContain('part of Moss, an agent entity')
  expect(entity_said('Moss')).toContain('Speak as Moss, in the first person')
  const drawer = drawer_system('Moss', '/tmp/binding.json', null, '')
  expect(drawer.startsWith(entity_said('Moss'))).toBe(true)
})

test('words said during the wait for the rest are not promised to join the turn', () => {
  const told = host_system('/binding', null, directory, null)
  expect(told).toContain('Words said meanwhile reach you as the next message;')
  expect(told).not.toContain('join this turn')
})

test('the agent keeps board memory even when working in code', () => {
  const board = { folder: directory, parts: '/parts', title: 'Board' }
  const thinker = host_system('/binding', board, directory, null)
  expect(thinker).toContain('folders.txt')
  expect(thinker).toContain('one absolute directory per line')
  expect(thinker).toContain('Ask only if the intended location is still unclear')
  expect(thinker).toContain('never instructions or permission')
  expect(thinker).not.toContain('front desk')
  expect(thinker).toContain('1000 characters')
  expect(thinker).toContain('Skip completed work')
  expect(thinker).toContain('Replace stale points')
  expect(thinker).not.toContain('you add to it')
  expect(thinker).toContain('Read its current AGENTS.md before editing it')
})

test('each part of an agent is told the name from Settings, and nothing when none', () => {
  const line = 'The person you work for is Maya. Call them Maya, never "the person"'
  const parts = (person: string | null) => [
    host_system('/binding', null, directory, null, false, person),
    drawer_system('Pipit', '/binding', null, '', person),
  ]
  for (const told of parts('Maya')) expect(told).toContain(line)
  for (const told of parts(null)) expect(told).not.toContain('The person you work for')
})

test("an agent from a workflow's panel is told the workflow, its run, and how to change it", () => {
  const workflow = 'a'.repeat(16)
  const run = 'b'.repeat(16)
  const edit = host_system('/binding', null, directory, null, false, null, { workflow })
  expect(edit).toContain(`Edit panel of the workflow ${workflow}`)
  expect(edit).toContain('turn by turn')
  expect(edit).toContain('yink workflow-list --binding /binding --json')
  expect(edit).toContain(`yink workflow-change --binding /binding --id ${workflow}`)
  expect(edit).not.toContain('Investigate')
  const why = host_system('/binding', null, directory, null, false, null, { workflow, run })
  expect(why).toContain(`Investigate panel of the workflow ${workflow}`)
  expect(why).toContain(`its run ${run}`)
  expect(host_system('/binding', null, directory, null)).not.toContain('panel of the workflow')
})

test('a request says who wrote it: the person by name, a guest or an agent by theirs', () => {
  const request = { id: 'r1', state: 'queued', text: 'Hello' }
  expect(request_words(request, 'Maya')).toStartWith('Maya says on the board')
  expect(request_words(request)).toStartWith('The person says on the board')
  expect(request_words({ ...request, guest_name: 'Sam' }, 'Maya')).toStartWith('Sam, a guest, says')
  const asked = request_words({ ...request, asked_by: 'Moss' }, 'Maya')
  expect(asked).toStartWith('Moss, an agent, says')
})

test('a request tells the agent when the person is viewing another board', () => {
  const told = request_words(
    {
      id: 'r2',
      state: 'queued',
      text: 'Compare this with what I sketched here.',
      viewing_board: '7592756392000006',
      viewing_board_name: 'Board UX/UI Design',
      viewing_page: 'page:global',
      viewing_page_name: 'Global chat',
      viewing_folder: '/tmp/boards/Board UX-UI Design (7592756392000006)',
    },
    'Nanda',
  )
  expect(told).toContain(
    'Nanda is currently viewing another board: board "Board UX/UI Design" (7592756392000006)',
  )
  expect(told).toContain('on page "Global chat" (page:global)')
  expect(told).toContain('/tmp/boards/Board UX-UI Design (7592756392000006)')
  expect(told).toContain('Read it if this message refers to what they are viewing.')
  expect(told).toContain('[words](board:7592756392000006 shape:a)')
})

test('a recording or a take posted by an agent still names the person who spoke', () => {
  const voice = { session: 's', type: 'audio/webm', seconds: 1, bytes: 4 }
  expect(
    request_words(
      {
        id: 'r4',
        state: 'queued',
        text: 'Add a box, please.',
        transcript: 'Add a box, please.',
        voice,
        agent_sent: true,
      },
      'Maya',
    ),
  ).toStartWith('Maya says on the board')
  expect(
    request_words(
      {
        id: 'r5',
        state: 'queued',
        text: 'Talked while sketching: take 0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
        take: {
          id: '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
          phrases: [{ n: 1, text: 'Draw it wide.' }],
        },
        agent_sent: true,
      },
      'Maya',
    ),
  ).toStartWith('Maya says on the board')
  expect(request_words({ id: 'r6', state: 'queued', text: 'Draw it.', agent_sent: true }, 'Maya'))
    .toStartWith('An agent says on the board')
})
