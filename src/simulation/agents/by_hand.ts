// An agent that runs in a terminal of its own, not started by Yink: it listens for its board with
// `yink whiteboard-listen`, does what it is asked, and answers with `yink whiteboard-ack`, as the
// help of those commands says.

import { StringDecoder } from 'node:string_decoder'
import type { Prng } from '../prng'
import { pick, prng_fork } from '../outside/chance'
import type { Program } from '../outside/program'
import { whole_check } from '../world/whole'
import type { World } from '../world/world'
import { command_judged, command_start, printed_json } from './command_checks'
import { command_made, said, yink_file, type Given, type Json } from './commands'
import { file_put } from './file_put'
import { hearing_install, transcriber_file } from './hearing'
import { ledger_of, type Agent } from './ledger'
import { makers_look } from '../steps/requests/makers'
import { untroubled } from './untroubled'
import { answer_shaped, shapes_read } from './answers'

export const session_file = '/usr/local/bin/session'
// How often an answer is sent before the agent gives it up, when the board is there.
const sends_max = 10
const wait_ms_max = 60_000

// How a session listens: over its output or a folder, whether it says by a pipe that it still
// lives, and with what it hears recordings.
export type Way = {
  readonly spool: boolean
  readonly pipe: boolean
  readonly hears: 'nothing' | 'each' | 'stays'
  // How many wait beside each other for the next request of a folder.
  readonly waiters?: number
}

type Work = { readonly id: string; readonly line: Json; readonly again: boolean }

// What each agent has finished, which it remembers from one session to the next.
const done_of = new WeakMap<Agent, Set<string>>()
// What came out of the folder of each, and when.
const printed_of = new WeakMap<Agent, Map<string, number>>()

export class Session {
  listener: Program | null = null
  private readonly prng: Prng
  private readonly had: Set<string>
  private readonly inbox: Work[] = []
  private readonly taken = new Set<string>()
  private at_work = false
  private count = 0

  constructor(
    private readonly world: World,
    readonly agent: Agent,
    readonly program: Program,
    readonly way: Way,
  ) {
    this.prng = prng_fork(program.random, 'works')
    this.had = done_of.get(agent) ?? new Set()
    done_of.set(agent, this.had)
    ledger_of(world).at_work.add(() => !program.gone && this.at_work)
    agent.hosts.add(program)
    world.person_is(program, agent.person)
    program.closing(() => this.listener?.input(null))
    void this.listens()
    for (let count = way.spool ? way.waiters ?? 1 : 0; count > 0; count -= 1) void this.waits()
  }

  private wait(ms: number): Promise<void> {
    return new Promise((done) => void this.world.clock.after(ms, this.program, done))
  }

  private ends(program: Program): Promise<void> {
    const { clock } = this.world
    return new Promise((done) => void program.on_end.add(() =>
      void clock.after(0, this.program, done)))
  }

  private get folder(): string {
    return `${this.agent.binding}.spool`
  }

  // Listening.

  private async listens(): Promise<void> {
    const { world, program, agent, way, prng } = this
    const args = ['whiteboard-listen', '--binding', agent.binding, '--jsonl',
      ...(way.spool ? ['--spool', this.folder] : []),
      ...(way.pipe ? ['--session-stdin'] : []),
      ...(way.hears === 'nothing' ? [] : ['--transcriber', transcriber_file]),
      ...(way.hears === 'stays' ? ['--transcriber-stays'] : [])]
    let refused = 0
    while (!program.gone) {
      // What it had in hand is told by the board. While one listens, the board refuses this.
      await this.asks_what_is_left()
      const listener = this.listener = world.mac.start(yink_file(world), args, {
        name: 'yink whiteboard-listen', env: world.mac.env, cwd: program.cwd, parent: program,
        stdin: way.pipe ? 'open' : 'none', outputs: [this.reader(), null],
      })
      agent.hosts.add(listener)
      world.person_is(listener, agent.person)
      await this.ends(listener)
      const { err } = listener.printed
      world.note(`a listener ${listener.pid} ended: ${err.trim() || 'silent'}`)
      if (/binding_rejected|invalid_binding|board_gone|generation_changed/.test(err)) {
        return program.finish({ code: 1, signal: null, error: null })
      }
      // Where another one listens it looks less and less often whether that one is gone.
      refused = /listener_busy|spool_busy/.test(err) ? Math.min(refused + 1, 6) : 0
      await this.wait(prng.between(1000, 10_000) * 2 ** refused / 2)
    }
  }

  private reader(): (bytes: Uint8Array) => void {
    const decoder = new StringDecoder('utf8')
    let rest = ''
    return (bytes) => {
      const lines = (rest + decoder.write(Buffer.from(bytes))).split('\n')
      rest = lines.pop()!
      for (const line of lines) this.world.clock.after(0, this.program, () => this.told(line))
    }
  }

  // One command that ends with each request, for programs that are woken by that.
  private async waits(): Promise<void> {
    await this.wait(2000)
    let stopped = 0
    while (!this.program.gone) {
      const next = this.starts(['whiteboard-next', '--spool', this.folder])
      void this.gives_up(next)
      await this.ends(next)
      const { out, err } = next.printed
      if (out.endsWith('\n')) {
        this.printed_once(printed_json(out)?.id)
        this.told(out.trimEnd())
        stopped = 0
      } else if (err.includes('usage_error') && this.listener?.gone === false) {
        await this.wait(5000)
      } else {
        // Where nobody listens it looks less and less often whether somebody does again.
        stopped = err.includes('listener_stopped') ? Math.min(stopped + 1, 5) : 0
        await this.wait(2000 * 2 ** stopped)
      }
    }
  }

  // A program that waits is ended now and then, as whatever takes too long is.
  private async gives_up(waiting: Program): Promise<void> {
    const { prng } = this
    if (!prng.chance(0.15)) return
    await this.wait(prng.between(1, 90_000))
    if (!waiting.gone) waiting.signal(pick(prng, ['SIGTERM', 'SIGINT', 'SIGKILL']))
  }

  // Each request comes out once, however many wait and however often the board tells it again, as
  // the help of the command says.
  private printed_once(id: unknown): void {
    const { world, agent } = this
    if (typeof id !== 'string') return
    const printed = printed_of.get(agent) ?? new Map<string, number>()
    printed_of.set(agent, printed)
    const before_ms = printed.get(id)
    // With a disk that fails it cannot be written down that it came out.
    if (world.mac.trouble === null) printed.set(id, world.clock.elapsed_ms())
    if (before_ms === undefined || world.since(before_ms) !== '') return
    world.finding('every request is done once', 'a request comes out of its folder twice',
      'yink whiteboard-next printed a request that another had printed before.',
      `${id} at ${before_ms} ms, and again`)
  }

  private starts(args: readonly string[], input: string | null = null): Program {
    const { world, agent, program } = this
    return command_start(
      { world, by: agent.person, cwd: program.cwd, env: world.mac.env, parent: program },
      { args, input })
  }

  private async asks_what_is_left(): Promise<void> {
    const { binding } = this.agent
    const { world } = this
    const args = ['--protocol', '4', '--binding', binding, '--json']
    const poll = this.starts(['whiteboard-poll', ...args])
    const well = untroubled(world)
    // It is refused while the one that listened before is not known to be gone.
    await command_judged(world, { name: 'whiteboard-poll', args, works: false }, poll)
    if (!poll.gone) await this.ends(poll)
    const { events, code } = printed_json(poll.printed.out) ?? {}
    const status = poll.ending?.code ?? null
    if (well() && status !== null && this.agent.ended_ms === null) {
      // It is refused while another of this agent listens.
      const ok = status === 0 || code === 'listener_busy'
      world.works('ask what is left', { ok, status, text: String(code) })
    }
    for (const event of (events ?? []) as Json[]) {
      if (typeof event.id === 'string') this.takes(event)
    }
  }

  // Working.

  private told(line: string): void {
    const event = printed_json(line)
    whole_check(this.world, 'An agent', 'what it is handed in a terminal', event)
    if (typeof event?.id !== 'string') {
      this.world.finding('the rest keeps working', 'a listener prints no request',
        'What an agent in a terminal is told is no request.', line.slice(0, 500))
      return
    }
    if (event.session !== this.agent.board) {
      this.world.finding('nobody sees what is not theirs', 'a listener tells of another board',
        'An agent in a terminal is told of a request on another board.', line.slice(0, 500))
    }
    makers_look(this.world, 'what is handed to an agent', [event])
    this.takes(event)
  }

  private takes(event: Json): void {
    const id = event.id as string
    if (this.taken.has(id) || this.had.has(id)) return
    this.taken.add(id)
    this.inbox.push({ id, line: event, again: event.state !== 'queued' })
    if (!this.at_work) void this.works()
  }

  private async works(): Promise<void> {
    this.at_work = true
    while (this.inbox.length > 0) await this.answers(this.inbox.shift()!)
    this.at_work = false
  }

  private given(id: string): Given {
    const { world, prng, agent, program } = this
    return {
      world, prng, by: agent.person, board: agent.board, binding: agent.binding,
      cwd: program.cwd, events: [id], at_work: true,
      ask: async (args) => {
        const child = this.starts(args)
        await this.ends(child)
        return printed_json(child.printed.out)
      },
    }
  }

  private async answers({ id, line, again }: Work): Promise<void> {
    const { world, prng, agent, program } = this
    const ledger = ledger_of(world)
    ledger.handed.push({ id, program, at_ms: world.clock.elapsed_ms(), again,
      text: String(line.text ?? ''), raw: line })
    const ack = ['whiteboard-ack', '--binding', agent.binding, '--event', id, '--json']
    // Refused when it had it before, or when the person stopped it meanwhile.
    await this.sent([...ack, '--state', 'received'])
    for (let left = ledger.calm() ? 1 : prng.below(4); left > 0; left -= 1) {
      const made = await command_made(this.given(id))
      if (made !== null) await command_judged(world, made, this.starts(made.args, made.input))
    }
    await this.wait(prng.between(1, ledger.calm() ? 500 : 20_000))
    const given = this.given(id)
    const { mark, text: plain } = said(given, 'agent answer', 4000, agent.board)
    const text = answer_shaped(prng, plain, shapes_read(world, id))
    this.count += 1
    const file = () => file_put(given, `answer-${program.pid}-${this.count}.txt`, text)
    const [args, input] = pick<() => [string[], string | null]>(prng, [
      () => [['--state', 'updated', '--message', text], null],
      () => [['--state', 'updated', '--message-file', file()], null],
      () => [['--stream'], text],
    ])()
    const about = { mark, agent, ids: [id], program, host: program }
    // From now on the board may have it, also when it ends before it says so.
    const unheard = ledger.answered({ ...about, end: 'unheard' })
    // Words an argument cannot hold, such as some that begin with a dash, go in a file then, and
    // what a board cannot hold at all is said plainly.
    let came = await this.sent([...ack, ...args], input)
    for (const other of [['--message-file', file()], ['--message', mark.word]]) {
      if (came === 'unfit') came = await this.sent([...ack, '--state', 'updated', ...other])
    }
    if (came === 'unheard') return
    ledger.answers.splice(ledger.answers.indexOf(unheard), 1)
    if (came !== 'taken') return
    this.had.add(id)
    ledger.answered({ ...about, end: 'answered' })
  }

  // An answer handed over word by word, as it is thought of. What the page shows meanwhile is the
  // beginning of it.
  private writes(args: readonly string[], text: string): Program {
    const { world, prng, agent, program } = this
    const child = command_start(
      { world, by: agent.person, cwd: program.cwd, env: world.mac.env, parent: program },
      { args, input: '' }, false)
    const id = args[args.indexOf('--event') + 1]
    const [bytes, parts] = [Buffer.from(text), prng.between(1, 6)]
    void (async () => {
      for (let at = 0; at < parts && !child.gone; at += 1) {
        // Cut anywhere, also within a letter.
        const [from, to] = [at, at + 1].map((one) => Math.floor(bytes.length * one / parts))
        child.input(bytes.subarray(from, to))
        await this.wait(prng.between(1, 700))
        if (!prng.chance(0.4)) continue
        const { json } = await world.stage.ask(`/api/whiteboard/chat?session=${agent.board}`)
        const item = ((json?.items ?? []) as Json[]).find((one) => one.id === id)
        const shown = String(item?.draft ?? '').trim()
        if (bytes.toString().trim().startsWith(shown)) continue
        if (ledger_of(world).told_by_others.has(id!)) continue
        world.finding('the rest keeps working', 'an answer is shown otherwise while it is written',
          'What a page shows of an answer that is being written is not what the agent wrote.',
          `shown ${JSON.stringify(shown)}\nwritten ${JSON.stringify(text)}`)
      }
      child.input(null)
    })()
    return child
  }

  // Sends it until the board took it, or says that the request is past that or is no more. One it
  // refuses again and again is left. `unheard` is one that it may have taken before, without a
  // word of it.
  private async sent(
    args: readonly string[], input: string | null = null,
  ): Promise<'taken' | 'refused' | 'unheard' | 'unfit'> {
    let unanswered = 0
    for (let sends = 0; sends < sends_max;) {
      const child = args.includes('--stream') ? this.writes(args, input!) : this.starts(args, input)
      await this.ends(child)
      if (child.ending?.code === 0) return 'taken'
      this.world.note(`${args.slice(5).join(' ').slice(0, 60)}: ${child.printed.out.slice(0, 200)}`)
      const code = printed_json(child.printed.out)?.code as unknown
      if (code === 'usage_error') return 'unfit'
      if (code === 'invalid_transition' || code === 'unknown_event') {
        return sends + unanswered > 0 ? 'unheard' : 'refused'
      }
      if (this.world.serving()) sends += 1
      else unanswered += 1
      await this.wait(Math.min(wait_ms_max, 1000 * 2 ** (sends + unanswered)))
      // It was told often enough that nobody is there, and tries again once somebody is.
      while (unanswered >= sends_max && !this.world.serving()) await this.wait(wait_ms_max)
    }
    return 'unheard'
  }
}

export function by_hand_install(world: World): void {
  // What it does is done by a Session, for as long as it runs.
  world.mac.install(session_file, { live: () => {} })
  hearing_install(world)
}

const sessions = new WeakMap<World, Set<Session>>()

export function sessions_of(world: World): Set<Session> {
  let all = sessions.get(world)
  if (all === undefined) sessions.set(world, all = new Set())
  for (const one of all) if (one.program.gone) all.delete(one)
  return all
}

export function session_start(world: World, agent: Agent, way: Way): Program {
  const program = world.mac.start(session_file, [agent.binding], {
    name: 'session', cwd: `${world.mac.home}/notes`, env: world.mac.env,
  })
  sessions_of(world).add(new Session(world, agent, program, way))
  return program
}
