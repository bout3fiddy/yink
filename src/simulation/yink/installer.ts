// What the install line (site/install) does to a computer that has Yink: it fetches a release,
// stops the board, points `current` to the new one, starts the board and waits for its answer, and
// puts the one before back when anything of that fails. It is a program like any other: it is
// slow, it may be stopped at any moment, and the disk may refuse it.

import type fs from 'node:fs'
import path from 'node:path'
import { Gone, type Program } from '../outside/program'
import type { Stand } from '../outside/programs'
import {
  port, release_files, runtime_file, settings_of, version_in, type Packs,
} from './install'

// The system's own keeper of the board, launchd.
export type Service = {
  // Stops the board and lets it be.
  stop(): void
  // Runs it now, and again whenever it ends badly.
  start(): void
  running(): boolean
}

export const install_script = '#!/bin/sh\n# The install line of Yink.\n'
export const downloads = 'https://github.com/bout3fiddy/yink/releases'
const placing = '.staging'
const install_site = 'yink.app/install'
const up_seconds_max = 60
// Told to stop, a program has as long before launchd ends it.
const stop_seconds_max = 20

export function installer_stand(packs: Packs, service: Service): Stand {
  return {
    live: (program) => {
      const { argv } = program.options
      const script = argv[1] === '-c' ? argv[2]! : program.computer.files.text(argv[1] ?? '')
      // The shell says that what it was given is no script.
      if (script !== null && /^\s*(<|x+$)/.test(script)) return program.exit(2)
      if (script === null || !(script === install_script || script.includes(install_site))) {
        throw program.not_simulated(`a script for /bin/sh: ${script?.slice(0, 80)}`)
      }
      const named = argv[1] === '-c' ? undefined : argv[2]
      void new Installer(program, packs, service).run(named).then((code) =>
        program.exit(code)).catch((error: unknown) => {
        if (!(error instanceof Gone)) program.failed(error, 'unhandledRejection')
      })
    },
  }
}

class Installer {
  private readonly files: typeof fs
  private readonly home: string
  // What is put back when the rest fails, once the board was stopped: where `current` led to, or
  // null when there was none.
  private restored: { readonly link: string | null } | null = null
  // The release it places, which says whose it is until all is done.
  private stage: string | null = null

  constructor(
    private readonly program: Program,
    private readonly packs: Packs,
    private readonly service: Service,
  ) {
    this.files = program.fs.api as unknown as typeof fs
    // An older release names its own folder.
    const { YINK_HOME = '' } = program.options.env
    this.home = YINK_HOME.replace(/\/releases\/[^/]+$/, '')
  }

  async run(named: string | undefined): Promise<number> {
    try {
      await this.installed(named)
      return 0
    } catch (error) {
      if (error instanceof Gone) throw error
      this.say((error as Error).message)
      if (this.restored !== null) await this.put_back(this.restored.link)
      return 1
    } finally {
      this.placed_all()
    }
  }

  // Whoever clears away from now on may take what it placed, but for the one in use.
  private placed_all(): void {
    if (this.stage === null) return
    this.files.rmSync(`${this.home}/${this.stage}/${placing}`, { force: true })
  }

  private say(line: string): void {
    this.program.output(1, Buffer.from(`${line}\n`))
  }

  private wait(ms: number): Promise<void> {
    return new Promise((done) => void this.program.timer(() => done(), ms, false, []))
  }

  private async installed(named: string | undefined): Promise<void> {
    const { files, home } = this
    files.mkdirSync(`${home}/releases`, { recursive: true })
    const kept = named === undefined ? undefined
      : files.readdirSync(`${home}/releases`).find((one) => one.startsWith(`${named}.`))
    const number = kept === undefined ? await this.download(named) : named!
    const link = this.link()
    const previous = link ?? this.flat_kept()
    const stage = kept === undefined ? this.placed(number) : `releases/${kept}`
    this.stage = stage
    files.writeFileSync(`${home}/${stage}/${placing}`, String(this.program.pid))
    this.whole(stage)
    const listed = named !== undefined || (number.startsWith('1.') && link !== null)
    const boards = listed ? await this.command('session-list', '--quiet') : ''
    this.restored = { link }
    await this.stopped()
    if (await this.answers('/')) throw new Error(`Port ${port} is in use.`)
    const settings = `${home}/settings.json`
    if (named === undefined && !files.existsSync(settings)) {
      files.writeFileSync(settings, settings_of(home, port), { mode: 0o600, flush: true })
    }
    this.pointed(stage)
    this.service.start()
    if (!(await this.up())) throw new Error('The board did not start.')
    if (listed && await this.command('session-list', '--quiet') !== boards) {
      throw new Error('The boards did not reopen.')
    }
    this.pruned(stage, previous)
    this.say('Yink is ready.')
  }

  // One that lay there may have lost some of its files.
  private whole(stage: string): void {
    const parts = [['lib/yink.mjs', 'command'], ['dist/index.html', 'page']] as const
    for (const [file, name] of parts) {
      const there = this.files.statSync(`${this.home}/${stage}/${file}`, { throwIfNoEntry: false })
      if (!there?.size) throw new Error(`The download is missing its ${name}.`)
    }
  }

  private link(): string | null {
    try {
      return this.files.readlinkSync(`${this.home}/current`)
    } catch {
      return null
    }
  }

  // A release that lies in the folder itself is copied to one of its own.
  private flat_kept(): string {
    const number = version_in(this.program.computer, this.home)
    if (number === null) throw new Error('There is no Yink to update.')
    return this.placed(number)
  }

  private async download(named: string | undefined): Promise<string> {
    const file = named === undefined ? 'latest/download/yink.tar.gz'
      : `download/v${named}/tldraw-sync.tar.gz`
    const answer = await this.program.fetch(`${downloads}/${file}`).catch(() => null)
    if (answer === null || !answer.ok) throw new Error('Yink did not download.')
    return (await answer.text()).trim()
  }

  // Unpacks a release beside those there are. The real one does not ask for its files to be on the
  // disk before it goes on, so after a power cut within half a minute Yink may not start again.
  // That is known, and would end many runs here, so this one asks.
  private placed(number: string): string {
    const stage = this.files.mkdtempSync(`${this.home}/releases/${number}.`)
    for (const [name, contents, mode] of release_files(this.packs, number)) {
      const file = path.join(stage, name)
      this.files.mkdirSync(path.dirname(file), { recursive: true })
      this.files.writeFileSync(file, contents, { mode, flush: true })
    }
    return path.relative(this.home, stage)
  }

  private pointed(stage: string): void {
    const pending = `${this.home}/.current.pending.${this.program.pid}`
    this.files.rmSync(pending, { force: true })
    this.files.symlinkSync(stage, pending)
    this.files.renameSync(pending, `${this.home}/current`)
  }

  private pruned(...kept: string[]): void {
    if (this.files.lstatSync(`${this.home}/lib`).isDirectory()) {
      this.files.rmSync(`${this.home}/lib`, { recursive: true })
      this.files.symlinkSync('current/lib', `${this.home}/lib`)
    }
    for (const name of ['dist', 'tools', 'package.json']) {
      this.files.rmSync(`${this.home}/${name}`, { recursive: true, force: true })
    }
    // Another update may have switched since, or may still be placing its own.
    const live = this.link()
    for (const name of this.files.readdirSync(`${this.home}/releases`)) {
      const one = `releases/${name}`
      if (kept.includes(one) || one === live || this.still_placed(one)) continue
      this.files.rmSync(`${this.home}/releases/${name}`, { recursive: true, force: true })
    }
  }

  private still_placed(release: string): boolean {
    const { programs, files } = this.program.computer
    const owner = files.text(`${this.home}/${release}/${placing}`)
    return owner !== null && programs.has(Number(owner))
  }

  private async stopped(): Promise<void> {
    this.service.stop()
    for (let count = 0; this.service.running() && count < stop_seconds_max; count += 1) {
      await this.wait(1000)
    }
    await this.command('stop').catch(() => {})
  }

  // What a command of the release that is there now says.
  private command(...args: string[]): Promise<string> {
    const { computer, options: { env } } = this.program
    const entry = `${this.home}/${this.link() === null ? '' : 'current/'}lib/yink.mjs`
    const program = computer.start(runtime_file(computer), [entry, ...args], {
      name: `yink ${args[0]}`, parent: this.program,
      env: { ...env, BOARD_DATA_DIR: `${this.home}/data` },
    })
    return new Promise((done, failed) => {
      program.on_end.add(({ code }) => computer.clock.after(0, this.program, () => {
        if (code === 0) done(program.printed.out)
        else failed(new Error(`Cannot ask the boards: ${program.printed.err.trim()}`))
      }))
    })
  }

  private async answers(where: string): Promise<boolean> {
    return this.program.fetch(`http://127.0.0.1:${port}${where}`).then(() => true, () => false)
  }

  private async up(): Promise<boolean> {
    for (let count = 0; count < up_seconds_max; count += 1) {
      if (await this.answers('/api/status?server=1')) return true
      await this.wait(1000)
    }
    return false
  }

  private async put_back(link: string | null): Promise<void> {
    await this.stopped()
    if (link === null) this.files.rmSync(`${this.home}/current`, { force: true })
    else if (this.link() !== link) this.pointed(link)
    this.service.start()
    if (!(await this.up())) this.say('The previous service did not answer.')
  }
}
