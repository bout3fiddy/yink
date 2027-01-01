import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { work_kept_file, work_store } from './work_kept'
import { sleep_drop, sleep_file } from '../server/agent_sleep'
import { ask_ms } from '../server/agent_models'
import { grant_open } from '../server/grant'
import { VirtualTime } from '../simulation/virtual_time'
import { saved_run } from './agent_host'
import { HostCore, request_words } from './agent_host_core'

const id = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function agents_folder(test_body: (binding: string) => void) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-work-'))

  try {
    test_body(path.join(folder, `${'b'.repeat(16)}-${id(9)}.binding`))
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

test('work kept beside a binding is read back by the next host there, written whole', () => {
  agents_folder((binding) => {
    const file = work_kept_file(binding)
    expect(file).toBe(binding.replace(/\.binding$/u, '.work'))
    expect(work_store(file).read()).toEqual([])

    const answer = {
      kind: 'ack', id: id(1), state: 'updated', message: 'Done.',
      turn: { id: id(1), part: 'answer' },
    } as const
    const failed = { kind: 'ack', id: id(3), state: 'failed', message: 'Not run again.' } as const
    const kept = [
      { id: id(2) }, { id: id(1), answer }, { id: id(3), answer: failed }, { id: id(4), cut: 1 },
    ]
    work_store(file).write(kept)
    expect(work_store(file).read()).toEqual(kept)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)])

    work_store(file).write([])
    expect(work_store(file).read()).toEqual([])
  })
})

test('work kept that cannot be read is none, never a reason not to start', () => {
  agents_folder((binding) => {
    const file = work_kept_file(binding)
    const damaged = [
      'not json',
      '{"id":"x"}',
      JSON.stringify([{ id: 7 }]),
      JSON.stringify([{ id: id(1), answer: { kind: 'write', line: '{}' } }]),
      JSON.stringify([{ id: id(1), answer: { kind: 'ack', id: id(2), state: 'updated' } }]),
      JSON.stringify([{ id: id(1), answer: { kind: 'ack', id: id(1), state: 'working' } }]),
      JSON.stringify([{ id: id(1), cut: -1 }]),
      JSON.stringify([{ id: id(1), cut: 9 }]),
      JSON.stringify([{ id: id(1), cut: 1, answer: { kind: 'ack', id: id(1), state: 'failed' } }]),
    ]

    for (const text of damaged) {
      fs.writeFileSync(file, text, { mode: 0o600 })
      expect(work_store(file).read()).toEqual([])
    }
  })
})

test('retiring a sleeping agent drops the work kept beside its binding', () => {
  agents_folder(binding => {
    fs.writeFileSync(binding, '')
    const file = work_kept_file(binding)
    work_store(file).write([{ id: id(1) }])
    sleep_drop(sleep_file(binding))
    expect(fs.readdirSync(path.dirname(binding))).toEqual([])
  })
})

test('the run lookup reads exactly the adopted thread without starting or steering a turn',
  async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-history-'))
    const program = path.join(folder, 'codex')
    const agent = { start: program, folder, permissions: 'ask' as const, name: 'ChatGPT' }
    const text = request_words({ id: id(1), state: 'received', text: 'Write it' })
    const items = [
      { type: 'userMessage', content: [{ type: 'text', text }] },
      { type: 'agentMessage', phase: 'final_answer', text: 'Written.' },
    ]
    const thread = { id: 'adopted', turns: [{ status: 'completed', items }] }
    try {
      fs.writeFileSync(program, [
        `#!${process.execPath}`,
        "import { createInterface } from 'node:readline'",
        "if (process.argv[2] !== 'app-server') process.exit(1)",
        "const calls = ['initialize', 'initialized', 'thread/read']",
        'for await (const line of createInterface({ input: process.stdin })) {',
        '  const { id, method, params } = JSON.parse(line)',
        '  if (calls.shift() !== method) process.exit(2)',
        '  if (calls.length > 0) continue',
        "  if (params.threadId !== 'adopted' || params.includeTurns !== true) process.exit(3)",
        `  console.log(JSON.stringify({ id, result: { thread: ${JSON.stringify(thread)} } }))`,
        '}',
      ].join('\n'), { mode: 0o700 })
      expect((await saved_run(agent, 'adopted'))?.get(id(1))).toBe('Written.')
      expect(await saved_run(agent, null)).toBeNull()
      for (const start of ['claude', 'agy']) {
        expect(await saved_run({ ...agent, start }, 'adopted')).toBeNull()
      }

      const time = new VirtualTime()
      const owner = grant_open({ kind: 'worker', id: 'host', time })
      const silent = saved_run(agent, 'adopted', owner)
      time.wall_step(ask_ms * 2)
      time.advance(ask_ms - 1)
      expect(owner.owned).toBe(1)
      time.advance(1)
      expect(await silent).toBeNull()
      expect(owner.live).toBe(true)
      expect(owner.owned).toBe(0)
      const reading = saved_run(agent, 'adopted', owner)
      owner.end()
      expect(await reading).toBeNull()
      expect(time.run_next_elapsed(ask_ms * 2)).toBe(false)
    } finally {
      fs.rmSync(folder, { recursive: true, force: true })
    }
  },
)

test('a failed store write sends nothing to the vendor and leaves the request ready', () => {
  let failed = true
  const core = new HostCore(() => id(9), undefined, undefined, {
    read: () => [],
    write() {
      if (failed) throw new Error('disk full')
    },
  })
  const request = { id: id(1), state: 'queued', text: 'Send it' }
  expect(() => core.request(request)).toThrow('disk full')
  expect(core.idle()).toBe(true)
  expect(core.holding()).toEqual([])
  failed = false
  expect(core.request(request).map(action => action.kind)).toEqual(['ack', 'write'])
})

import { event_message_valid } from '../shared/whiteboard'

test('a tool step of astral characters is a status line the board accepts', () => {
  const core = new HostCore(() => id(2))
  const sent = core.request({ id: id(1), state: 'received', text: 'Do the work' })
  const wrote = sent.find(action => action.kind === 'write')
  if (wrote?.kind !== 'write') throw new Error('no user line was sent')
  core.claude({ type: 'user', isReplay: true, uuid: JSON.parse(wrote.line).uuid })
  const actions = core.claude({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'tool',
          name: 'Bash',
          input: { description: '😀'.repeat(150) },
        },
      ],
    },
  })
  const ack = actions.find(action => action.kind === 'ack')
  if (ack?.kind !== 'ack') throw new Error('no working status was sent')
  expect(event_message_valid('working', ack.message)).toBe(true)
  expect(ack.message!.length).toBeLessThanOrEqual(280)
})

test('a long or hidden-character tool request is still a question the board accepts', async () => {
  const { question_of } = await import('./agent_host')
  const { question_detail_max, question_valid } = await import('../shared/whiteboard')
  const key = '00000000-0000-4000-8000-000000000001'
  const ask = (tool: string, input: Record<string, unknown>) =>
    question_of({ kind: 'ask', key, tool, input }, '/board')

  expect(question_valid(ask('Bash', { command: 'ls -la' }))).toBe(true)
  expect(question_valid(ask('Bash', { command: '' }))).toBe(true)
  expect(question_valid(ask('Bash', { command: '   ' }))).toBe(true)

  const long = 'echo ' + 'x'.repeat(12_001)
  const clamped = ask('Bash', { command: long })
  expect(question_valid(clamped)).toBe(true)
  expect(clamped).toMatchObject({
    detail: 'echo ' + 'x'.repeat(question_detail_max - 6) + '…',
    shell: true,
  })

  const hidden = 'rm -rf\u202e\x07\u{e0001} /tmp'
  expect(question_valid(ask('Bash', { command: hidden }))).toBe(true)
  expect(question_valid(ask('\u202e' + 'x'.repeat(200), { file_path: hidden }))).toBe(true)
  expect(question_valid(ask('Bash', { payload: hidden }))).toBe(true)
})

test('what is approved spells out hidden signs, and leaves plain words and emoji', async () => {
  const { question_of } = await import('./agent_host')
  const key = '00000000-0000-4000-8000-000000000001'
  const shown = (input: Record<string, unknown>) =>
    question_of({ kind: 'ask', key, tool: 'Bash', input }, '/board')
  const spelled = [
    ['echo hi\u{e0001}\u{e003f} x', 'echo hi\\u{e0001}\\u{e003f} x'],
    ['rm \u202e/tmp\x07', 'rm \\u{202e}/tmp\\u{7}'],
    ['ls a\u200bb\u00ad', 'ls a\\u{200b}b\\u{ad}'],
    ['ls 1\ufe0f a\u200db', 'ls 1\\u{fe0f} a\\u{200d}b'],
    ['ls\rrm x\ud800', 'ls\\u{d}rm x\\u{d800}'],
    ['\u200b', '\\u{200b}'],
  ]
  for (const [raw, detail] of spelled) {
    expect(shown({ command: raw })).toMatchObject({ detail })
    expect(shown({ file_path: raw })).toMatchObject({ detail })
  }
  for (const plain of ['ls -la\n\techo "é ü 日本 نام"', 'echo ❤️ 👩🏽‍💻 👁️‍🗨️']) {
    expect(shown({ command: plain })).toMatchObject({ detail: plain })
  }
})

test('a crash-orphaned work working copy is swept when its kept work is read', () => {
  agents_folder((binding) => {
    const file = work_kept_file(binding)
    work_store(file).write([{ id: id(1) }])
    const temporary = `${file}.tmp`
    fs.writeFileSync(temporary, '{"kept":[', { mode: 0o600 })
    expect(work_store(file).read()).toEqual([{ id: id(1) }])
    expect(fs.existsSync(temporary)).toBe(false)
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)])
  })
})

test('an updated or failed kept answer with no answer text is not kept for replay', () => {
  agents_folder((binding) => {
    const store = work_store(work_kept_file(binding))
    const updated = {
      id: id(6),
      answer: { kind: 'ack' as const, id: id(6), state: 'updated' as const },
    }
    const failed = {
      id: id(7),
      answer: { kind: 'ack' as const, id: id(7), state: 'failed' as const },
    }
    store.write([updated, failed] as never)
    expect(store.read()).toEqual([])
    expect(new HostCore(() => id(9), undefined, undefined, store).unheard()).toEqual([])
    const answered = {
      id: id(8),
      answer: { kind: 'ack' as const, id: id(8), state: 'updated' as const, message: 'All done.' },
    }
    store.write([answered] as never)
    expect(store.read()).toEqual([answered] as never)
    expect(new HostCore(() => id(9), undefined, undefined, store).unheard()).toEqual([
      { kind: 'ack', id: id(8), state: 'received' },
      answered.answer,
    ])
  })
})
