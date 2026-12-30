import path from 'node:path'
import { assert } from '../../shared/assert'
import type { Prng } from '../prng'
import type { Clock } from './clock'
import { file_error, Files } from './files'
import type { Host, Network } from './network'
import { Program, type Ending, type ProgramOptions } from './program'
import { program_name, stand_run, type Stand } from './programs'
import { prng_fork } from './chance'

export type Started = Partial<Omit<ProgramOptions, 'argv' | 'random'>> & { readonly name?: string }

export type Trouble = {
  changing?(program: Program, what: string, file: string): 'go on' | 'stop' | 'full' | 'broken'
  changed?(program: Program, what: string, file: string): 'go on' | 'stop'
}

const programs_max = 200
const ended_max = 1000
const patience_ms = 20_000
const pid_max = 99_999

export class Computer {
  readonly files: Files
  readonly programs = new Map<number, Program>()
  readonly home: string
  readonly uid = 501
  readonly env: Record<string, string>
  date_skew_ms = 0
  trouble: Trouble | null = null
  disk_ms_max = 4
  asleep_until_ms = 0
  readonly sleeps: { readonly at_ms: number; readonly until_ms: number }[] = []
  clocks_asleep: 'go on' | 'either' = 'either'
  private stood_ms = 0
  private readonly stood: { readonly at_ms: number; readonly for_ms: number }[] = []
  start_refusal: ((name: string) => boolean) | null = null
  readonly refused_ms: number[] = []
  changes_count = 0
  readonly ended: { program: Program; ending: Ending }[] = []
  ended_count = 0
  remembers: (program: Program) => boolean = () => false
  on_program_start: ((program: Program) => void) | null = null
  on_program_end: ((program: Program, ending: Ending) => void) | null = null
  on_changed: ((program: Program, file: string) => void) | null = null
  on_wait: ((program: Program, file: string) => void) | null = null
  on_signal: ((by: Program, to: Program, signal: string) => void) | null = null
  pid_wanted: number | null = null
  on_not_simulated: ((what: string) => void) | null = null
  private readonly stands = new Map<string, Stand>()
  private pid_last: number
  private readonly pid_first: number
  private starts_count = 0

  constructor(
    readonly clock: Clock,
    readonly network: Network,
    readonly host: Host,
    readonly random: Prng,
    readonly user: string,
  ) {
    this.files = new Files(() => this.date_ms(), this.uid)
    this.home = `/Users/${user}`
    this.pid_first = this.pid_last = random.between(300, 90_000)
    this.env = {
      HOME: this.home, USER: user, LOGNAME: user, SHELL: '/bin/zsh', LANG: 'en_US.UTF-8',
      PATH: `${this.home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:` +
        '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: '/private/tmp/ada/',
    }
    for (const folder of ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/private/tmp', '/Users']) {
      this.files.make_folder(folder, 0o755, 0)
    }
    this.files.make_folder('/private/tmp', 0o777, 0).mode = 0o777
    this.files.make_link('/tmp', '/private/tmp')
    this.files.make_folder(this.env.TMPDIR!, 0o700)
    this.files.make_folder(this.home)
  }

  date_ms(): number {
    return Math.floor(this.clock.date_ms() + this.date_skew_ms)
  }

  install(file: string, stand: Stand, contents = `#!${file}\n`): void {
    this.files.make_file(file, contents, 0o755, file.startsWith(this.home) ? this.uid : 0)
    this.stands.set(file, stand)
  }

  install_named(name: string, stand: Stand): void {
    assert(!name.includes('/'), 'a name says no place')
    this.stands.set(name, stand)
  }

  stand_at(file: string): Stand | undefined {
    return this.stands.get(file) ?? this.stands.get(path.basename(file))
  }

  real_path(file: string): string {
    const { folder, name } = this.files.find(file, 0, 'realpath')
    return path.join(this.files.path_of(folder), name)
  }

  folder_there(folder: string): boolean {
    try {
      return this.files.find(folder, this.uid, 'chdir').node?.kind === 'folder'
    } catch {
      return false
    }
  }

  pid_next(): number {
    const wanted = this.pid_wanted
    this.pid_wanted = null
    if (wanted !== null && !this.programs.has(wanted)) return wanted
    do {
      this.pid_last += this.random.between(1, 4)
      if (this.pid_last > pid_max) this.pid_last = 100
    } while (this.programs.has(this.pid_last))
    return this.pid_last
  }

  start_refused(program: Program, name: string): Error | null {
    assert(program.computer === this, 'a program starts others on its own computer')
    if (this.start_refusal === null || !this.start_refusal(name)) return null
    this.refused_ms.push(this.clock.elapsed_ms())
    return Object.assign(new Error(`spawn ${name} EAGAIN`), {
      code: 'EAGAIN', errno: -35, syscall: `spawn ${name}`, path: name,
    })
  }

  start(file: string, args: readonly string[], given: Started = {}): Program {
    const stand = this.stand_at(file)
    if (stand === undefined) {
      this.not_simulated(`the program ${file}`)
      throw file_error('ENOENT', 'spawn', file)
    }
    const program = this.program_new(file, args, given)
    this.clock.after(this.random.below(4), program, () => stand_run(program, stand))
    return program
  }

  program_new(file: string, args: readonly string[], given: Started): Program {
    assert(this.programs.size < programs_max, 'the programs at work are bounded')
    const name = given.name ?? program_name(file, args)
    this.starts_count += 1
    const program = new Program(this, this.pid_next(), {
      name,
      argv: [file, ...args],
      env: { ...(given.env ?? this.env) },
      cwd: given.cwd ?? this.home,
      parent: given.parent ?? null,
      group: given.group ?? null,
      outputs: given.outputs ?? [null, null],
      stdin: given.stdin ?? 'none',
      ...(given.typed !== undefined && { typed: given.typed }),
      random: prng_fork(this.random, `${name} ${this.starts_count}`),
    })
    this.programs.set(program.pid, program)
    this.on_program_start?.(program)
    return program
  }

  start_beside(program: Program, name: string): Program {
    this.starts_count += 1
    const beside = new Program(this, program.pid, {
      ...program.options, name, stdin: 'none', parent: null,
      random: prng_fork(this.random, `${name} ${this.starts_count}`),
    })
    program.closing(() => beside.finish({ code: 0, signal: null, error: null }))
    return beside
  }

  kill(pid: number, signal: string, uid: number, by: Program): true {
    assert(uid === this.uid || uid === 0, 'the programs are one person’s')
    const none = Object.assign(new Error('kill ESRCH'), {
      code: 'ESRCH', errno: -3, syscall: 'kill',
    })
    const to = pid > 0 ? [this.programs.get(pid)].filter((one) => one !== undefined)
      : [...this.programs.values()].filter((one) => one.group === -pid)
    if (to.length === 0) throw none
    for (const program of to) {
      this.on_signal?.(by, program, signal)
      if (signal !== '0') this.clock.after(0, null, () => program.signal(signal))
    }
    return true
  }

  program_ended(program: Program): void {
    if (this.programs.get(program.pid) === program) this.programs.delete(program.pid)
    this.ended.push({ program, ending: program.ending! })
    this.ended_count += 1
    if (this.ended.length > ended_max) {
      const first = this.ended.findIndex((one) => !this.remembers(one.program))
      this.ended.splice(Math.max(0, first), 1)
    }
    this.on_program_end?.(program, program.ending!)
  }

  not_simulated(what: string): void {
    this.on_not_simulated?.(what)
  }

  changing(program: Program, what: string, file: string, grows: boolean): void {
    this.changes_count += 1
    const wanted = this.trouble?.changing?.(program, what, file) ?? 'go on'
    if (wanted === 'stop') this.stopped(program)
    if (wanted === 'full' && grows) throw this.met(program, file_error('ENOSPC', what, file))
    if (wanted === 'broken') throw this.met(program, file_error('EIO', what, file))
  }

  readonly met_by = new WeakMap<Error, Program>()

  private met(program: Program, error: Error): Error {
    this.met_by.set(error, program)
    return error
  }

  changed(program: Program, what: string, file: string): void {
    if (what !== 'utimes') this.on_changed?.(program, file)
    if ((this.trouble?.changed?.(program, what, file) ?? 'go on') === 'stop') this.stopped(program)
  }

  private stopped(program: Program): never {
    program.finish({ code: null, signal: 'SIGKILL', error: null })
    program.check()
    throw new Error('A stopped program goes no further.')
  }

  disk_delay_ms(random: Prng): number {
    return random.chance(0.6) ? 0 : random.below(this.disk_ms_max + 1)
  }

  readonly power_cuts_ms: number[] = []
  readonly started_by_itself: (() => void)[] = []

  power_cut(): void {
    this.power_cuts_ms.push(this.clock.elapsed_ms())
    for (const program of [...this.programs.values()]) {
      program.finish({ code: null, signal: 'SIGKILL', error: null })
    }
    this.files.power_cut((bound) => this.random.below(bound))
    this.pid_last = this.pid_first
    for (const start of this.started_by_itself) start()
  }

  shut_down(done: (by_themselves: boolean) => void): void {
    for (const program of [...this.programs.values()]) program.signal('SIGTERM')
    this.clock.after(patience_ms, null, () => {
      const left = [...this.programs.values()]
      for (const program of left) program.finish({ code: null, signal: 'SIGKILL', error: null })
      this.files.shut_down()
      this.pid_last = this.pid_first
      for (const start of this.started_by_itself) start()
      done(left.length === 0)
    })
  }

  awake_ms(): number {
    return this.clock.elapsed_ms() - this.stood_ms
  }

  stood_between(from_ms: number, until_ms: number): number {
    return this.stood.filter(({ at_ms }) => at_ms >= from_ms && at_ms < until_ms)
      .reduce((sum, { at_ms, for_ms }) => sum + Math.min(for_ms, until_ms - at_ms), 0)
  }

  slept_between(from_ms: number, until_ms: number): number {
    return this.sleeps.reduce((sum, one) =>
      sum + Math.max(0, Math.min(one.until_ms, until_ms) - Math.max(one.at_ms, from_ms)), 0)
  }

  sleep(duration_ms: number): void {
    assert(duration_ms > 0, 'a sleep takes time')
    if (this.asleep_until_ms > this.clock.elapsed_ms()) return
    const until_ms = this.clock.elapsed_ms() + duration_ms
    this.asleep_until_ms = until_ms
    this.sleeps.push({ at_ms: this.clock.elapsed_ms(), until_ms })
    this.network.reach_set(this.host, 'hung')
    const stands = this.random.chance(0.5) && this.clocks_asleep === 'either'
    if (stands) {
      this.stood_ms += duration_ms
      this.stood.push({ at_ms: this.clock.elapsed_ms(), for_ms: duration_ms })
    }
    this.clock.hold(
      (owner) => owner instanceof Program && owner.computer === this, until_ms, stands,
    )
    this.clock.after(duration_ms, null, () => this.network.reach_set(this.host, 'up'))
  }
}
