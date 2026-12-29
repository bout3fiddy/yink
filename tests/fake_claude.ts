// A stand-in for Claude Code over stream-json, for the host's journeys: it speaks the same
// lines the real one does (replay, tool use, a question before acting, interrupt, result) and
// decides what to do from the words it is sent. Reads --model and --effort.
//
//   "Choose a name"  -> names itself Pip; Ash, when it carries on Pip's chat and has read it
//   "slow:"          -> takes a step that lasts until it is interrupted
//   "fail:"          -> takes two steps, then fails, saying the words after "fail:"
//   "ask:"           -> asks before running a command, then runs it or not
//   "offer: {…}"   -> answers with those words as a visual
//   "Which model?"   -> answers with the model it was started with, or "default"
//   "What were you told?" -> whether it was told the board and given the primer
//   "Your drawer gave back" -> the host's own message: draws it and answers "Drew it myself."
//   anything else    -> reads a file, then answers with the words
//
//   "cut:"           -> takes a step that lasts until the program is killed; told that it was,
//                       it goes on and answers with the words and the session it is in
//   "dies:"          -> ends at once, each time it is started
//   "busy:"          -> accepts steering before the turn ends
//   "helper:"        -> starts a helper and answers, then resumes when that helper ends
//
// As a drawer it answers "Drew: " and the words, or hands up one with "handup:".
// The old desk always swallows the message, so a regression cannot pass by forwarding it.

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// Keep a synthetic task in flight until the test has observed the state that depends
// on it. The original task lengths are upper bounds. No application clocks change.
async function observed(step: string, limit_ms: number) {
  const root = process.env.BOARD_DATA_DIR
  if (!root) throw Error('Missing disposable board')
  const file = join(root, step)
  const until = performance.now() + limit_ms
  while (performance.now() < until) {
    if (existsSync(file)) return unlinkSync(file)
    await Bun.sleep(20)
  }
  throw Error('Missing test observation ' + step)
}

if (process.argv.includes('--version')) {
  process.stdout.write('2.1.358 (Claude Code)\n')
  process.exit(0)
}

const say = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`)
// Each call says how much context it was sent, and each turn how much of the plan is left and
// the model's window: Opus with 620,000 of a million, and 41% of the plan left at noon tomorrow.
const usage = { input_tokens: 20_000, cache_read_input_tokens: 600_000 }
const result = (text: string, subtype = 'success') => {
  const resetsAt = Math.floor(Date.now() / 1000) + 86_400
  const windows = { five_hour: { utilization: 0.59, resetsAt } }
  say({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: windows } })
  const modelUsage = { 'claude-opus-5-5': { contextWindow: 1_000_000 } }
  say({ type: 'result', subtype, is_error: subtype !== 'success', result: text, modelUsage })
}
const tool = (name: string, input: object) => {
  const content = [{ type: 'tool_use', name, input }]
  say({ type: 'assistant', message: { model: 'claude-opus-5-5', content, usage } })
}

let slow = false
let asking: string | null = null
let told_board = false
const system = process.argv[process.argv.indexOf('--append-system-prompt') + 1] ?? ''
const model_at = process.argv.indexOf('--model')
const model = model_at < 0 ? 'default' : process.argv[model_at + 1]
const resume_at = process.argv.indexOf('--resume')
const resumed = resume_at < 0 ? null : (process.argv[resume_at + 1] ?? null)
const session_id = resumed ?? `fake-session-${crypto.randomUUID().slice(0, 8)}`
let steering: { words: string; timer: ReturnType<typeof setTimeout> } | null = null
const level_at = process.argv.indexOf('--effort')
const level = level_at < 0 ? 'default' : process.argv[level_at + 1]
const models = [
  { value: 'default', resolvedModel: 'fake-opus', displayName: 'Default', description: 'Opus' },
  { value: 'opus', resolvedModel: 'fake-opus', displayName: 'Opus', description: 'For most',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'fable', resolvedModel: 'fake-fable', displayName: 'Fable', description: 'For hard',
    supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
  { value: 'sonnet', resolvedModel: 'fake-sonnet', displayName: 'Sonnet', description: 'Quick' },
  { value: 'haiku', resolvedModel: 'fake-haiku', displayName: 'Haiku', description: 'Quickest' },
  { value: 'fake-opus-1', resolvedModel: 'fake-opus-1', displayName: 'Opus 1', overflow: true },
]
say({ type: 'system', subtype: 'init', model: 'fake', apiKeySource: 'none', session_id })

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)

  if (message.type === 'control_request' && message.request.subtype === 'initialize') {
    const response = { subtype: 'success', request_id: message.request_id, response: { models } }
    say({ type: 'control_response', response })
    continue
  }

  if (message.type === 'control_request' && message.request.subtype === 'interrupt') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } })

    if (slow) {
      slow = false
      result('', 'error_during_execution')
    }

    continue
  }

  if (message.type === 'control_response' && message.response.request_id === asking) {
    asking = null
    const allowed = message.response.response.behavior === 'allow'

    if (allowed) tool('Bash', { command: 'bun run test:browser', description: 'Run the lane tests' })

    await Bun.sleep(300)
    result(allowed ? 'Allowed, and the lane tests pass.' : 'Not run: you said no.')
    continue
  }

  if (message.type !== 'user') continue

  say({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message })
  const text: string = message.message.content[0].text
  told_board ||= text.includes('The board now, from')

  // A request's words are its second paragraph; what the host tells of the board comes after.
  // A workflow's run says which workflow first, and its recipe is the paragraph after.
  const parts = text.split('\n\n')
  const workflow = parts[1]?.startsWith('Run the workflow ') === true
  const words = (workflow ? parts[2] : parts[1]) ?? ''

  if (system.includes('the front desk')) {
    result('ANSWER: swallowed')
    continue
  }
  if (steering !== null) {
    clearTimeout(steering.timer)
    result('Built: ' + steering.words + ' / ' + words)
    steering = null
    continue
  }

  if (system.includes('You are the drawer,')) {
    tool('Bash', { command: 'yink whiteboard-edit', description: 'Apply one edit' })
    if (words.includes('long:')) await observed('spare-finished', 4000)
    else await Bun.sleep(300)
    result(words.includes('handup:') ? 'HANDUP: it needs thought.' : `Drew: ${words}`)
    continue
  }

  if (text.includes('Choose a name')) {
    const read = text.includes('a chat there that Pip began') && text.includes('Person: hello')
    result(read ? 'Ash' : 'Pip')
  } else if (text.startsWith('You were stopped from outside, and')) {
    result('Checked on my helper.')
  } else if (text.startsWith('Your drawer gave back')) {
    tool('Bash', { command: 'yink whiteboard-edit', description: 'Draw it myself' })
    await Bun.sleep(300)
    result('Drew it myself.')
  } else if (words.includes('What were you told?')) {
    const primed = system.includes('whiteboard-edit --binding')
    const here = process.cwd().endsWith(`/boards/Agents (${process.env.YINK_BOARD})`)
    const told = `Told the board: ${told_board ? 'yes' : 'no'}. Primed: ${primed ? 'yes' : 'no'}.`
    result(`${told} Here: ${here ? 'yes' : 'no'}.`)
  } else if (words.includes('Which level?')) {
    result('Started ' + model + ' with ' + level + '.')
  } else if (words.includes('Which model?')) {
    result(`I work with ${model}.`)
  } else if (words.includes('resume?')) {
    result(`Resumed: ${resumed ?? 'fresh'} (session ${session_id}).`)
  } else if (words.includes('bg:')) {
    spawn('sleep', ['60'], { stdio: 'ignore' })
    result('Started background job.')
  } else if (words.includes('helper:')) {
    const description = words.replace(/^.*helper:\s*/u, '')
    const task = { task_id: 'a1', task_type: 'local_agent', description, start_time: Date.now() }
    tool('Agent', { description, prompt: description, run_in_background: true })
    say({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
    say({ type: 'system', subtype: 'task_started', task_id: 'a1', description })
    result('Started a helper.')
    await observed('helper-working', 4000)
    say({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed' })
    say({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    say({ type: 'system', subtype: 'init', model: 'fake', apiKeySource: 'none', session_id })
    tool('Read', { file_path: '/repo/helper.md' })
    await observed('agent-resumed', 3000)
    result('My helper found it.')
  } else if (words.includes('offline:')) {
    appendFileSync(join(process.env.BOARD_DATA_DIR!, 'executions'), '1')
    tool('Bash', { command: 'sleep 1', description: 'Wait for outage' })
    await observed('offline', 30_000)
    result('Finished offline.')
  } else if (words.includes('offer:')) {
    const visual = words.replace(/^.*?offer:\s*/su, '')
    result(`That belongs on another board.\n\n\`\`\`visual\n${visual}\n\`\`\``)
  } else if (words.includes('busy:')) {
    tool('Bash', { command: 'bun run build', description: 'Build it' })
    const timer = setTimeout(() => {
      steering = null
      result('Built: ' + words)
    }, 5000)
    steering = { words, timer }
  } else if (words.includes('fail:')) {
    tool('Bash', { command: 'curl -s localhost:4321', description: 'Looked for the preview host' })
    await Bun.sleep(200)
    tool('Read', { file_path: '/repo/preview.log' })
    await Bun.sleep(200)
    result(words.replace(/^.*fail:\s*/su, ''), 'error_during_execution')
  } else if (words.includes('dies:')) {
    process.exit(1)
  } else if (words.includes('cut:')) {
    if (text.includes('You were stopped from outside while')) {
      result(`Went on with ${words.replace(/^.*cut:\s*/su, '')} in ${session_id}.`)
    } else {
      appendFileSync(join(process.env.BOARD_DATA_DIR!, 'cut-runs'), `${session_id}\n`)
      tool('Bash', { command: 'bun run gate', description: 'Run the gate' })
    }
  } else if (words.includes('slow:')) {
    slow = true
    tool('Bash', { command: 'sleep 600', description: 'Wait for the slow thing' })
  } else if (words.includes('ask:')) {
    asking = crypto.randomUUID()
    const input = { command: 'bun run test:browser --grep "lanes"', description: 'Run the lanes' }
    const request = { subtype: 'can_use_tool', tool_name: 'Bash', input }
    say({ type: 'control_request', request_id: asking, request })
  } else {
    tool('Read', { file_path: '/repo/notes.md' })
    await Bun.sleep(300)
    result(`You said: ${words}`)
  }
}
