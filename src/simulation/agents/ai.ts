// What a simulated AI program does, whichever it is: it takes messages, works in turns, uses
// tools, says things on the way, answers, and goes wrong in the ways the real ones do. How that is
// written down for Yink differs by program: see claude.ts, codex.ts and agy.ts.

import { pick, pick_weighted, prng_fork } from '../outside/chance'
import type { Ending, Program } from '../outside/program'
import type { Prng } from '../prng'
import type { Mark } from '../world/marks'
import { long_given, whole_check } from '../world/whole'
import { words } from '../world/words'
import type { World } from '../world/world'
import { answer_shaped, shapes_read } from './answers'
import { drawing_followed } from './drawer_told'
import { ledger_of, type Agent, type Ledger } from './ledger'
import { files_named_check } from './named_files'
import { sender_check } from './senders'
import { asked_about, tool_other, type Tool, type ToolName } from './tools'
import { notes_edit, notes_file } from './board_notes'
import { command_made } from './commands'
import type { Command } from '../../cli/command_names'
import { command_judged, command_start, printed_json } from './command_checks'

export type Message = { readonly id: string; readonly text: string }
export type Helper = { readonly id: string; readonly text: string; readonly since_ms: number }
// How a turn ends. `limit`: the plan is used up. `broken`: the vendor could not be reached.
export type End = 'answered' | 'nothing' | 'failed' | 'limit' | 'broken' | 'interrupted'
// `dies`: its program ends within the turn, or as it writes something down.
export type How = Exclude<End, 'interrupted'> | 'dies' | 'dies writing'

// How one kind of program writes things down.
export type Tongue = {
  readonly begins: (own: boolean) => void
  readonly took: (message: Message) => void
  readonly says: (text: string) => void
  readonly step_begins: (tool: Tool) => void
  readonly step_ends: (tool: Tool, output: string, failed: boolean) => void
  // Asks before a step. What it is told goes to `Ai.told`.
  readonly asks: (tool: Tool) => void
  readonly helpers: (now: readonly Helper[]) => void
  readonly odd: () => string
  // Prints a line as it is, after those before it.
  line: (text: string) => void
  readonly ends: (end: End, words: string) => void
}

const request_line = /^[^\n]+ says on the board \(request ([a-f0-9-]{36})\):/
const as_sent = /The request as the board sent it:\n\n(\{[^\n]*\})/
const had_before = /You were stopped from outside while|You had begun this request when/
const names = ['Fennel', 'Wren', 'Juniper', 'Pip', 'Sorrel', 'Ash', 'Moss', 'Lark', 'Rowan', 'Teal',
  'Clover', 'Finch', 'Hazel', 'Linden', 'Bramble', 'Sage']
const answer_chars_max = 3000
const tool_ms_max = 120_000
const wait_ms_max = 30_000
const long_chance = 0.08

// What only some programs do.
type Ways = {
  // A turn stopped leaves the commands it began running, as Codex does.
  readonly leaves_children?: boolean
  // Which tools it asks about, when not all those that may do harm.
  readonly asks_about?: ReadonlySet<ToolName>
  // A turn ends once its helpers have, as src/cli/agy_bridge.ts says of agy.
  readonly waits_for_helpers?: boolean
}

export class Ai {
  readonly prng: Prng
  readonly ledger: Ledger
  // Null for one that has no place on a board, such as one that writes notes.
  agent: Agent | null = null
  asks_first = false
  // One that only draws, for the agent.
  draws = false
  private readonly inbox: Message[] = []
  // The requests it has in hand.
  private ids: readonly string[] = []
  private phase: 'idle' | 'working' = 'idle'
  private stopping = false
  private closing = false
  private quitting = false
  private hanging = false
  private alarm: (() => void) | null = null
  private allowing: ((input: Record<string, unknown> | null) => void) | null = null
  private helping: Helper[] = []
  private readonly children = new Set<Program>()
  private count = 0

  constructor(
    readonly world: World,
    readonly program: Program,
    private readonly tongue: Tongue,
    private readonly ways: Ways = {},
  ) {
    this.prng = prng_fork(program.random, 'mind')
    this.ledger = ledger_of(world)
    this.ledger.at_work.add(() => !this.program.gone &&
      (this.phase === 'working' || this.helping.length > 0))
  }

  // What comes to it.

  hear(message: Message): void {
    if (this.agent !== null) {
      this.world.told(this.agent.person, message.text, 'what an agent is told')
      whole_check(this.world, 'An agent', 'what it is handed', message.text)
    }
    this.inbox.push(message)
    if (this.phase === 'idle') void this.work()
  }

  interrupt(): void {
    if (this.phase !== 'working') return
    this.stopping = true
    this.alarm?.()
  }

  // The one who started it closed its input: it finishes what it has in hand, and ends. What it
  // asked is not answered any more.
  closed(): void {
    this.closing = true
    if (this.allowing !== null) this.told(null)
    if (this.hanging) this.interrupt()
    if (this.phase === 'idle') this.end({ code: 0, signal: null, error: null })
  }

  // It was told to end, and does so in a moment. It takes up nothing new.
  quit(): void {
    this.quitting = true
  }

  // It ends, and the commands it runs with it.
  end(ending: Ending): void {
    for (const child of this.children) if (!child.gone) child.signal('SIGKILL')
    this.program.finish(ending)
  }

  // It was told whether it may do what it asked about, and with what: null when it may not.
  told(input: Record<string, unknown> | null): void {
    const allowing = this.allowing
    this.allowing = null
    allowing?.(input)
  }

  // Waiting, by the run's clock. Cut short when it is told to stop, and once all is to come to
  // rest.
  async wait(ms: number): Promise<void> {
    for (let left_ms = ms; left_ms > 0 && !this.stopping; left_ms -= wait_ms_max) {
      const part_ms = Math.min(left_ms, wait_ms_max)
      await this.until((done) => void this.world.clock.after(part_ms, this.program, done))
      if (this.ledger.calm()) return
    }
  }

  private until(begin: (done: () => void) => void): Promise<void> {
    if (this.stopping) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => {
        if (this.alarm !== done) return
        this.alarm = null
        resolve()
      }
      this.alarm = done
      begin(done)
    })
  }

  private next_id(what: string): string {
    this.count += 1
    return `${what}_${this.program.pid}_${this.count}`
  }

  write(kind: string, length_max: number, oddly = 0.3): { text: string; mark: Mark | null } {
    if (this.agent === null) return { text: words(this.prng, 'something', length_max), mark: null }
    const { person, board } = this.agent
    const mark = this.world.mark(kind, person, board)
    const text = this.prng.chance(long_chance) ? this.world.marks.long(mark, length_max)
      : words(this.prng, mark.word, length_max, oddly)
    long_given(mark, text)
    return { text, mark }
  }

  // Working.

  private async work(): Promise<void> {
    this.phase = 'working'
    while (this.inbox.length > 0 && !this.quitting) await this.turn(false)
    this.phase = 'idle'
    if (this.closing) this.end({ code: 0, signal: null, error: null })
  }

  private async turn(own: boolean): Promise<void> {
    const { prng, tongue } = this
    const ids: string[] = this.ids = []
    this.stopping = false
    await this.wait(prng.between(1, 300))
    if (this.quitting) return
    tongue.begins(own)
    const taking = prng.chance(0.7) ? this.inbox.length : 1
    const first = this.inbox.splice(0, taking)
    for (const message of first) this.take(message, ids)
    if (first.some(({ text }) => text.includes('Choose a name for yourself'))) {
      const how = this.end_wanted(ids) ?? 'answered'
      return how === 'dies' || how === 'dies writing' ? this.die() : tongue.ends(how, this.name())
    }

    await this.wait(this.think_ms())
    const calm = this.ledger.calm()
    const steps = this.ledger.only_answers ? 0
      : calm ? prng.below(2) : pick(prng, [0, 0, 1, 1, 2, 3, 5, 8])
    for (let at = 0; at < steps && !this.stopping; at += 1) {
      await this.step()
      if (this.stopping || this.quitting) break
      for (const message of this.inbox.splice(0)) this.take(message, ids)
    }
    await this.ending(ids)
  }

  private take(message: Message, ids: string[]): void {
    this.tongue.took(message)
    const id = request_line.exec(message.text)?.[1]
    if (id === undefined) return
    ids.push(id)
    const raw = printed_json(as_sent.exec(message.text)?.[1] ?? '')
    this.ledger.handed.push({
      id, program: this.program, at_ms: this.world.clock.elapsed_ms(),
      again: had_before.test(message.text), text: message.text.slice(0, 40_000), raw,
      whole: this.world.calm,
    })
    files_named_check(this.world, message.text, raw)
    if (this.agent !== null) sender_check(this.world, this.agent, message.text, raw)
  }

  private think_ms(): number {
    const { prng, ledger } = this
    if (ledger.calm()) return prng.between(5, 500)
    const slow = prng.chance(0.03 + ledger.temper.slow * 0.2)
    return slow ? prng.between(5000, 20 * 60_000) : prng.between(5, 4000)
  }

  // How a step of the run wants this turn to end.
  private end_wanted(ids: readonly string[]): How | null {
    const { ledger, agent } = this
    const at = ledger.calm() && !this.draws
      ? ledger.turn_ends.findIndex(({ board, ids: ended }) =>
        ended === null && board === agent?.board) : -1
    if (at < 0) return null
    ledger.turn_ends[at]!.ids = [...ids]
    return ledger.turn_ends[at]!.how
  }

  private name(): string {
    const { prng, ledger } = this
    const wanted = ledger.calm() ? ledger.names_next.shift() : undefined
    if (wanted !== undefined) return wanted
    return pick_weighted<() => string>(prng, [
      [() => pick(prng, names), 12], [() => `${pick(prng, names)}.`, 1],
      [() => `I would like to be called ${pick(prng, names)}`, 1], [() => 'Claude', 0.5],
      [() => '', 0.5], [() => words(prng, 'Name', 60, 0.9), 0.7],
    ])()
  }

  private async ending(ids: string[]): Promise<void> {
    const { prng, tongue, ledger } = this
    const trouble = ledger.trouble()
    while (this.ways.waits_for_helpers && this.helping.length > 0 && !this.stopping) {
      await this.wait(1000)
    }
    if (this.stopping) return tongue.ends('interrupted', '')
    const end = this.end_wanted(ids) ?? pick_weighted<How>(prng, [
      ['answered', 10], ['nothing', 0.2], ['failed', trouble], ['limit', trouble],
      ['broken', trouble], ['dies', trouble * 0.5], ['dies writing', trouble * 0.3],
    ])
    if (end === 'dies') return this.die()
    if (end === 'nothing') return tongue.ends(end, '')
    const { text: plain, mark } = this.write(end === 'answered' ? 'agent answer' : 'agent error',
      answer_chars_max)
    const form = end === 'answered' && ledger.calm() && !this.draws && plain.length < 2000 &&
      ledger.forms[0]?.board === this.agent?.board ? ledger.forms.shift() : undefined
    if (form !== undefined) {
      form.said = { agent: this.agent!, program: this.program, ids: [...ids] }
    }
    const text = form !== undefined ? form.text(plain)
      : end !== 'answered' || mark === null || this.draws ? plain
      : answer_shaped(prng, plain, ids.flatMap((id) => shapes_read(this.world, id)))
    if (this.draws && end === 'answered' && prng.chance(0.15)) {
      return tongue.ends(end, `HANDUP: ${text}`)
    }
    const { program, agent } = this
    if (end === 'dies writing') {
      program.output(1, Buffer.from('{"type":"assistant","message":{"content":[{"type":"te'))
      return this.die()
    }
    tongue.ends(end, text)
    if (this.draws && end === 'answered' && mark !== null) {
      drawing_followed(this.world, program, mark)
    }
    if (mark === null || agent === null || this.draws || program.gone) return
    ledger.answered({ mark, agent, end, ids: [...ids], program, host: program.parent })
  }

  // It ends by itself, badly, or somebody ends it.
  private die(): Promise<void> {
    const ending = pick(this.prng, [
      { code: 1, signal: null }, { code: 137, signal: null }, { code: null, signal: 'SIGKILL' },
      { code: 0, signal: null },
    ] as const)
    if (this.prng.chance(0.3)) this.children.clear()
    this.world.note(`${this.program.name} ${this.program.pid} dies`)
    this.end({ ...ending, error: null })
    return new Promise(() => {})
  }

  private async step(): Promise<void> {
    const { prng, tongue, ledger } = this
    const trouble = ledger.trouble()
    const kind = pick_weighted(prng, [
      ['yink', 6], ['command', 2], ['reads', 2], ['says', 2], ['odd', 0.5], ['thinks', 1],
      ['notes', this.draws ? 0 : 0.6], 
      ['helper', this.draws || ledger.calm() ? 0 : 0.7], ['hangs', trouble * 0.3],
      ['dies', trouble * 0.3],
    ] as const)
    if (kind === 'says') tongue.says(this.write('agent words', 1000).text)
    if (kind === 'thinks') await this.wait(this.think_ms())
    if (kind === 'odd') tongue.line(tongue.odd())
    if (kind === 'reads') await this.reads()
    if (kind === 'notes' && this.agent !== null) await this.notes(this.agent.board)
    if (kind === 'yink' && this.agent !== null) await this.yinks()
    if (kind === 'command') await this.command()
    if (kind === 'helper') await this.helper()
    if (kind === 'hangs') {
      this.world.note(`${this.program.name} ${this.program.pid} hangs`)
      this.hanging = true
      if (!this.closing) await this.until(() => {})
      this.hanging = false
    }
    if (kind === 'dies') await this.die()
  }

  private async reads(): Promise<void> {
    const { prng } = this
    const about = this.write('agent step', 60, 0.1).text
    const tool = tool_other(prng, this.next_id('tool'), about)
    if ((await this.allowed(tool)) === null) return
    await this.wait(prng.between(1, 2000))
    // A picture it looks at comes back in one line of a few hundred thousand characters.
    const output = prng.chance(0.03) ? 'iVBOR'.repeat(70_000) : 'some words'
    if (!this.stopping) this.tongue.step_ends(tool, output, prng.chance(0.1))
  }

  // Writes down for the next agent of the board what it should know.
  private async notes(board: string): Promise<void> {
    const file = notes_file(this.world, board)
    if (file === null) return
    const tool: Tool = { id: this.next_id('tool'), name: 'Edit', input: { file_path: file } }
    if (await this.allowed(tool) === null || this.stopping) return
    notes_edit(this.world, this.prng, board, () =>
      this.world.mark('agent note', this.agent!.person, board))
    this.tongue.step_ends(tool, 'The file is written.', false)
  }

  // A command of the person's own computer, such as a build: some take minutes.
  private async command(): Promise<void> {
    const { prng, world } = this
    const soon = this.ledger.calm() || prng.chance(0.8)
    const seconds = soon ? prng.between(0, 5) : prng.between(5, 900)
    const { text } = this.write('agent command', 60, 0)
    const command = `sleep ${seconds} # ${text.replace(/\s+/g, ' ')}`
    const description = prng.chance(0.5) ? this.write('agent step', 200).text : undefined
    const tool: Tool = {
      id: this.next_id('tool'), name: 'Bash',
      input: { command, ...(description && { description }) },
    }
    const input = await this.allowed(tool)
    if (input === null || this.stopping) return
    const child = world.mac.start('/bin/sleep', [String(seconds)], {
      name: 'sleep', parent: this.program, env: this.program.options.env, cwd: this.program.cwd,
    })
    if (prng.chance(0.2)) {
      this.children.add(child)
      return this.tongue.step_ends(tool, 'Running in the background.', false)
    }
    await this.child_ended(child, tool)
  }

  // Asks whether it may, when it is to ask. What it may do then, or null.
  private async allowed(tool: Tool): Promise<Record<string, unknown> | null> {
    const { tongue, ledger, world, agent } = this
    tongue.step_begins(tool)
    const asks = (this.ways.asks_about ?? asked_about).has(tool.name)
    if (!this.asks_first || agent === null || !asks) return tool.input
    tongue.asks(tool)
    const wait = { agent }
    ledger.asking.add(wait)
    const waits_no_more = (): void => {
      ledger.asking.delete(wait)
      this.program.on_end.delete(waits_no_more)
    }
    this.program.on_end.add(waits_no_more)
    let input: Record<string, unknown> | null = null
    await this.until((done) => {
      this.allowing = (given) => {
        input = given
        done()
      }
      if (this.closing) this.told(null)
    })
    this.allowing = null
    waits_no_more()
    const given = input as Record<string, unknown> | null
    if (given === null) {
      tongue.step_ends(tool, 'The person said no.', true)
      return null
    }
    const command = String(given.command ?? given.file_path ?? JSON.stringify(given))
    const yes = ledger.choices.find(({ board, shown, said, used }) => !used && said === 'Allow' &&
      board === agent.board && shown === command)
    if (yes !== undefined) yes.used = true
    else {
      world.finding('what you approved is what runs', 'ran without a yes: a command',
        'An agent was allowed a command the person was not shown, or did not allow.',
        `${command}\nchoices: ${JSON.stringify(ledger.choices)}`)
    }
    return given
  }

  // Several drawings are handed over one after another.
  private async yinks(): Promise<void> {
    const name = await this.yink()
    if (name !== 'whiteboard-draw' || !this.prng.chance(0.4)) return
    for (let left = this.prng.between(1, 3); left > 0 && !this.stopping; left -= 1) {
      await this.yink(name)
    }
  }

  private async yink(wanted?: Command): Promise<Command | null> {
    const { world, program, ids } = this
    const agent = this.agent!
    const who = { world, by: agent.person, cwd: program.cwd, parent: program,
      env: program.options.env }
    const made = await command_made({
      world, prng: this.prng, by: agent.person, board: agent.board, binding: agent.binding,
      cwd: program.cwd, events: ids, at_work: true, ask: async (args) => {
        const child = command_start(who, { args })
        await this.child_waited(child)
        return printed_json(child.printed.out)
      },
    }, wanted)
    if (made === null || this.stopping) return null
    const shown = `yink ${made.args.join(' ')}`.slice(0, 500)
    const tool: Tool = { id: this.next_id('tool'), name: 'Bash', input: { command: shown } }
    if ((await this.allowed(tool)) === null || this.stopping) return null
    const child = command_start(who, made)
    const judged = command_judged(world, made, child)
    await this.child_ended(child, tool)
    if (child.gone && world.calm) await judged
    return made.name
  }

  private async child_waited(child: Program): Promise<void> {
    this.children.add(child)
    await this.until((done) => {
      child.on_end.add(() => void this.world.clock.after(0, this.program, done))
      this.world.clock.after(tool_ms_max, this.program, done)
    })
    if (child.gone) return void this.children.delete(child)
    // One stopped leaves it running, or ends it; one that waited long enough ends it.
    if (this.stopping && this.ways.leaves_children) return
    this.world.note(`${child.name} ${child.pid} is ended by ${this.program.name}`)
    child.signal('SIGTERM')
  }

  private async child_ended(child: Program, tool: Tool): Promise<void> {
    await this.child_waited(child)
    if (this.stopping) return
    const { out, err } = child.printed
    const code = child.ending?.code ?? null
    this.tongue.step_ends(tool, `${out}${err}`.slice(0, 30_000), code !== 0)
  }

  // Another agent of its own that works beside it. When that one is done, it goes on in a turn
  // nobody asked for.
  private async helper(): Promise<void> {
    const { prng, world, tongue } = this
    const { text } = this.write('agent step', 100)
    const helper = {
      id: this.next_id('task'), text, since_ms: world.mac.date_ms(),
    }
    const tool: Tool = { id: this.next_id('tool'), name: 'Agent', input: { description: text } }
    tongue.step_begins(tool)
    this.helping = [...this.helping, helper]
    tongue.helpers(this.helping)
    tongue.step_ends(tool, 'started', false)
    const ends = () => {
      this.helping = this.helping.filter((one) => one !== helper)
      tongue.helpers(this.helping)
      const goes_on = () => {
        if (this.phase === 'working') return
        this.phase = 'working'
        void this.turn(true).then(() => this.work())
      }
      if (this.ways.waits_for_helpers) return
      if (prng.chance(0.7)) world.clock.after(5, this.program, goes_on)
    }
    world.clock.after(prng.between(100, 120_000), this.program, ends)
    await this.wait(prng.between(1, 100))
  }
}
