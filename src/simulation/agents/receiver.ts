// A program of the person's own that waits at a socket file for the requests of one agent, which
// Yink hands to it (`yink whiteboard-wake`): one request in a line for each connection, and one
// line back with the answer. It runs apart from Yink, and now and then does not do as it should.

import type { EventEmitter } from 'node:events'
import type { Program } from '../outside/program'
import { net_module } from '../outside/sockets'
import { pick } from '../outside/chance'
import type { Person } from '../world/person'
import type { World } from '../world/world'
import { printed_json } from './command_checks'
import type { Json } from './commands'
import { ledger_of, type Agent } from './ledger'

const receiver_file = '/usr/local/bin/receives'
const answer_length_max = 4000

type Line = EventEmitter & { end(text?: string): void; destroy(): void; write(text: string): void }

// One agent whose requests go to a receiver, by the name both know.
export type Woken = { readonly agent: Agent; readonly name: string; program: Program | null }

const all_of = new WeakMap<World, Map<Agent, Woken>>()

export function woken_of(world: World): Map<Agent, Woken> {
  let all = all_of.get(world)
  if (all === undefined) all_of.set(world, all = new Map())
  return all
}

// The board said to another program, that asked with an agent's right, which receiver its requests
// go to from now on, or that they go to none. The person then sees to that one as to any other.
export function woken_told(world: World, by: Person, said: Json | null): void {
  const agent = [...ledger_of(world).agents.values()].find(({ person }) => person === by)
  if (agent === undefined || typeof said?.enabled !== 'boolean') return
  const all = woken_of(world)
  const before = all.get(agent)
  const name = said.enabled ? String(said.receiver) : null
  if (before?.name === name) return
  before?.program?.signal('SIGTERM')
  all.delete(agent)
  if (name === null) return
  const woken: Woken = { agent, name, program: null }
  all.set(agent, woken)
  // At any other time it is started when somebody sees to it.
  if (ledger_of(world).calm()) receiver_start(world, woken)
}

export function receiver_start(world: World, woken: Woken): void {
  const { agent, name } = woken
  const program = woken.program = world.mac.start(receiver_file, [name], {
    name: 'receives', cwd: world.mac.home, env: world.mac.env,
  })
  world.person_is(program, agent.person)
  const { mkdirSync, rmSync, chmodSync } = program.fs.api as {
    mkdirSync: (folder: string, how: object) => void
    rmSync: (file: string, how: object) => void
    chmodSync: (file: string, mode: number) => void
  }
  const folder = `${world.mac.home}/.board-rx`
  const file = `${folder}/${name}.sock`
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    // One that was killed left its file.
    rmSync(file, { force: true })
    program.umask = 0o177
    const server = net_module(program).createServer((line: Line) => served(world, woken, line))
    server.listen(file, () => chmodSync(file, 0o600))
  } catch {
    // No room on the disk for it now.
    program.finish({ code: 1, signal: null, error: null })
  }
}

function served(world: World, { agent, program: receiver }: Woken, line: Line): void {
  const program = receiver!
  const { random } = program
  const ledger = ledger_of(world)
  const trouble = ledger.trouble() * 0.25
  let text = ''
  line.on('error', () => line.destroy())
  line.on('data', (chunk: Buffer) => program.enter(() => {
    text += chunk.toString()
    if (!text.endsWith('\n')) return
    const asked = printed_json(text)
    if (typeof asked?.id !== 'string') {
      world.finding('the rest keeps working', 'a receiver is handed no request',
        'What a receiver is handed is no request.', text.slice(0, 500))
      return line.destroy()
    }
    if (asked.session !== agent.board) {
      world.finding('nobody sees what is not theirs', 'a receiver is handed another board',
        'A receiver is handed a request of another board.', text.slice(0, 500))
    }
    const at_ms = world.clock.elapsed_ms()
    ledger.handed.push({ id: asked.id, program, at_ms, again: false, text: asked.text ?? '',
      raw: asked })
    const wait_ms = random.between(1, ledger.calm() ? 500 : random.chance(0.1) ? 40_000 : 9000)
    world.clock.after(wait_ms, program, () => {
      if (random.chance(trouble)) return badly(program, line, asked)
      answers(world, agent, program, line, asked)
    })
  }))
}

function answers(world: World, agent: Agent, program: Program, line: Line, asked: Json): void {
  const { random } = program
  const mark = world.mark('agent answer', agent.person, agent.board)
  const reply = random.chance(0.8) ? `${mark.word} it is done`
    : `${mark.word} ${'long '.repeat(random.below(answer_length_max / 5 - 5))}done`
  line.end(`${JSON.stringify({ version: 1, session: asked.session, id: asked.id, reply })}\n`)
  // Whether it came there in time, the board says: else the person is told that nobody knows.
  ledger_of(world).answered({ mark, agent, end: 'handed over', ids: [asked.id], program,
    host: world.server })
}

// It falls over, says nothing, or says what is no answer.
function badly(program: Program, line: Line, asked: Json): void {
  const { random } = program
  const right = { version: 1, session: asked.session, id: asked.id, reply: 'done' }
  pick<() => void>(random, [
    () => program.finish({ code: 1, signal: null, error: null }),
    () => {},
    () => line.destroy(),
    () => line.end(JSON.stringify(right)),
    () => line.end(`${JSON.stringify(right)}\n`.slice(0, random.below(60))),
    () => line.end(`${JSON.stringify({ ...right, id: 'another' })}\n`),
    () => line.end(`${JSON.stringify({ ...right, reply: '' })}\n`),
    () => line.end(`${JSON.stringify({ ...right, more: 1 })}\n`),
    () => line.end(`${'x'.repeat(40_000)}\n`),
  ])()
}

export function receiver_install(world: World): void {
  // What it does is done above, for as long as it runs.
  world.mac.install(receiver_file, { live: () => {} })
}
