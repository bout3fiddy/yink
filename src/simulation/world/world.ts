// One run: a computer with Yink on it, the devices and people around it, and what the run knows of
// them. Everything the server sends and everything on its disk is looked through here.

import { assert } from '../../shared/assert'
import { guest_ttl_ms } from '../../shared/multiplayer'
import { pick, prng_fork, prng_named } from '../outside/chance'
import { Clock } from '../outside/clock'
import { Computer } from '../outside/computer'
import { written_ms_max } from '../outside/files'
import { site_add } from '../outside/internet'
import { Host, Network, type Place, type Sent } from '../outside/network'
import { Program } from '../outside/program'
import { is_yink } from '../outside/programs'
import { known_of, type Known } from '../known'
import type { Prng } from '../prng'
import {
  port, runtime_file, runtime_install, version_in, yink_install, type Install, type Packs,
} from '../yink/install'
import { install_script, installer_stand } from '../yink/installer'
import { older, version } from '../yink/version'
import { answers_watch } from './answers'
import { Asked } from './asked'
import { Browser, type BrowserKind } from './browser'
import { crowded_watch } from './crowded'
import type { Effect, Json } from './effects'
import type { Comparison } from './comparisons'
import { Findings, key_of, type Finding } from './findings'
import { Kinds } from './kinds'
import { handed_look } from './names'
import { Marks, type Mark } from './marks'
import { may_write, Person, refused } from './person'
import { Rates } from './rates'
import type { Roads } from './roads'
import { Slots } from './slots'
import { long_given } from './whole'
import { words } from './words'

// As launchd has it: a program that ended badly is started again, not at once.
const start_again_ms = 10_000
const starts_failed_max = 4
// A little more than it takes until a network that lost a request says so.
const answer_ms_max = 65_000
const log_lines_max = 4000
// How often words are long and counted, to see where they are cut, and how long they are at least.
const long_chance = 0.08
const long_min = 60
const body_read_max = 100_000
// Said to a request that is no good in itself, whatever there is on the computer.
const not_understood = new Set([400, 405, 411, 413, 414, 415, 422, 431, 501])
// What an agent says of itself, and asks about others, with nothing to do.
const tells_of_itself = /^\/api\/whiteboard\/(members|gauges|thinking)$/
// But by these an agent comes or goes.
const changes_members = /^yink whiteboard-(join|members|revoke|replace)$/
// How far the date of a device may be from the computer's before it is wrong.
const date_off_ms_max = 60_000
// Said on purpose. A device cannot be met now, as when no helper for it can be started: its page
// asks again. The drawing has changed, and no page is open that could make a picture of it, or the
// one that was asked did not make it in time.
// The programs that hear whether a sentence is over are not there in a run, which it says. How a
// device's meetings went is kept only when the device itself says it, on its own line. Nobody can
// say which release is the newest while the internet does not answer.
const errors_meant = [
  [503, 'POST /api/direct'], [503, 'GET /api/drawing.png'], [503, 'POST /api/autosend'],
  [503, 'POST /api/telemetry'], [503, 'POST /api/whiteboard/render'], [503, 'POST /api/update'],
] as const
// What people wrote is refused with these, in words meant for them.
const for_people = /"code":"(invalid_name|key_in_clear|text_not_plain|unknown_model)"/

export type Recorded = {
  readonly by: Person
  readonly method: string
  readonly path: string
  readonly headers: Record<string, string>
  readonly body: Uint8Array | null
  // The number of the program that asked, for one a program or a browser asked itself.
  readonly pid?: number
}

type Sighting = { reader: Person; mark: Mark; at_ms: number; where: string }

export function json_of(body: Uint8Array | null, limit = body_read_max): Json | null {
  // Spaces and the sign of UTF-8 may stand before it: Yink reads it all the same.
  const start = body?.find((byte) => ![0x20, 0x0a, 0x0d, 0x09, 0xef, 0xbb, 0xbf].includes(byte))
  if (body === null || body.length > limit || start !== 0x7b) return null
  try {
    return JSON.parse(new TextDecoder().decode(body)) as Json
  } catch {
    return null
  }
}

const written = ({ method, path, body }: Recorded): string =>
  `${method} ${path} ${body === null ? '' : Buffer.from(body.slice(0, body_read_max)).toString()}`

export class World {
  readonly clock: Clock
  readonly network: Network
  readonly mac: Computer
  readonly place: Install
  readonly marks: Marks
  readonly findings = new Findings()
  readonly compared = new Set<Comparison>()
  readonly slots: Slots
  readonly log: string[] = []
  // The one whose computer it is, on the computer itself.
  readonly you = new Person('you', 'you')
  readonly stage: Browser
  // Every browser there is, the person's paired devices among them.
  readonly browsers: Browser[] = []
  // The program that serves the board, while it runs.
  server: Program | null = null
  // When the last program of the board ended.
  ended_ms = -1
  // What is known to be wrong with the one that runs: all else that is wrong may come of it.
  wrong: Known | null = null
  // Whether the board is meant to run: not after it was stopped on purpose.
  wanted = true
  // Set while the install line has taken the board from launchd: nothing else starts it then.
  installing = false
  // The newest release there is to download.
  newest = version
  // Where updates come from.
  readonly sites: readonly Host[]
  // The way to the board from any network, in the runs that have it.
  roads: Roads | null = null
  // Set while a run makes trouble for which an error is the right answer.
  readonly trouble = {
    disk_full: false, damaged: null as string | null,
    // What was damaged before and put right.
    mended: [] as string[],
  }
  step = 0
  // Told as each step begins: for whoever looks on.
  on_step: (() => void) | null = null
  // Requests as they were really made, to be tried again by others and in other ways.
  private readonly asked_kept = new Asked()
  readonly asked: readonly Recorded[] = this.asked_kept.all
  // The changes asked for since somebody began to look, each with all it says.
  writes: string[] | null = null
  readonly not_simulated = new Set<string>()
  // The boards the run made, besides the first.
  readonly boards = new Set<string>()
  // Those deleted while an earlier release ran, which knows only the files it made itself.
  readonly boards_ended_older = new Set<string>()
  // The person's devices that are paired, and the guests let in, by the number Yink gave them.
  readonly paired = new Set<Browser>()
  readonly guest_ids = new Map<Browser, string>()
  // Steps begun and not ended.
  steps_waiting = 0
  // The names of all that were begun until now.
  readonly steps_done = new Set<string>()
  // What people end before they leave their devices alone for long, or put them out of sight.
  readonly leaves: ((dark: boolean) => Promise<unknown>)[] = []
  // How much a run may do in all, in jobs of its clock. Past it a run goes to its end.
  jobs_most = 120_000
  // Who tells whether an agent still works, though nothing asked is open.
  readonly work_goes_on: (() => boolean)[] = []
  // How often agents did something on a board.
  agents_did = 0
  // Who is told of each program that starts.
  readonly starting = new Set<(program: Program) => void>()
  // What is put right again once all trouble is over.
  readonly heals: (() => void)[] = []
  // What the places of the releases answer instead for a while, and whether these have moved.
  sites_say: (() => Response) | null = null
  releases_moved = false
  // Set by a step in which hours may pass and others go on with their work: what is another
  // afterwards is not taken for what the step did.
  much_went_on = false
  // More time to pass before the next step.
  skip_ms = 0
  // All trouble is over for a while: no step may begin any now.
  quiet = false
  // Nothing is wrong now, and nothing else goes on: what is rightly asked is done.
  calm = false
  // How the person's own requests were answered, by address: one never granted in any run is wrong.
  readonly answers = new Map<string, { granted: number; refused: number }>()
  // Codes shown to pair a device with, when, and by which program of the board.
  readonly codes_shown = new Map<string, { at_ms: number; server: Program | null }>()
  // Words nobody but their owner may ever be sent, by what they are.
  readonly secrets = new Map<string, { what: string; readers: Set<Person> }>()
  // What to do once it is known how a request was answered.
  private readonly answered = new Map<Sent, (answer: { status: number }) => void>()
  private readonly errors = new Map<Sent, Finding>()
  readonly rates = new Rates(this)
  readonly kinds = new Kinds(this)
  private readonly people = new WeakMap<Program, Person>()
  // Pages open in a browser: whoever has the browser in their hands has them.
  readonly pages = new Map<Program, Browser>()
  // Boards somebody drew on through Yink's own page: who keeps count of other drawing cannot know.
  readonly boards_paged = new Set<string>()
  private readonly sightings: Sighting[] = []
  private readonly prng: Prng
  // The board's programs that came to serve it.
  private readonly served = new WeakSet<Program>()
  // The release that served last, and so wrote what is there.
  private served_by: string | null = null
  private hosts_count = 10
  private starts_failed = 0
  // When the board last stopped itself, by an error of its own.
  private gave_up_ms = -Infinity

  constructor(
    readonly seed: number,
    started_ms: number,
    readonly packs: Packs,
    private readonly effects: readonly Effect[],
  ) {
    this.prng = prng_named(seed, 'world')
    this.clock = new Clock(started_ms)
    this.network = new Network(this.clock, prng_named(seed, 'network'))
    // In some runs much of what one program writes to another comes in parts, or later at once.
    const cuts = prng_named(seed, 'pieces')
    this.network.pieces.begins(cuts, cuts.chance(0.3) ? pick(cuts, [0.1, 0.6]) : 0)
    this.marks = new Marks(prng_named(seed, 'marks'))
    this.slots = new Slots(this)
    this.mac = this.computer('mac', 'ada')
    // How each of them measures time while the computer sleeps is known of Node only.
    const node = this.prng.chance(0.7)
    if (node) this.mac.clocks_asleep = 'go on'
    runtime_install(this.mac, packs, node ? 'node' : 'bun')
    this.place = yink_install(this.mac, packs)
    this.sites = this.sites_add()
    this.mac.on_program_start = (program) => this.started(program)
    this.mac.on_changed = (program, file) => this.rates.did(program, 'writes', file)
    this.mac.on_program_end = (program, ending) => this.ended(program, ending)
    this.network.on_sent = (to, about, bytes) => this.sent(to, about, bytes)
    this.network.on_request = (from, request, about) => this.request(from, request, about)
    this.network.held_up = ({ owner }, { method, url }) =>
      owner instanceof Program ? this.rates.wait_ms(owner, `${method} ${url}`) : 0
    // Its address says which board it is about.
    this.network.on_told = (_, to, bytes, url) => {
      if (to.owner !== this.server) return
      this.writes?.push(`SOCKET ${url} ${Buffer.from(bytes).toString()}`)
    }
    crowded_watch(this)
    answers_watch(this)
    this.stage = this.browser(this.you, this.mac, 'mac', `http://localhost:${port}`)
  }

  // Setting up.

  // What the updating of Yink asks of others.
  private sites_add(): Host[] {
    const releases = '/bout3fiddy/yink/releases'
    const releases_since = '/yink-canvas/yink/releases'
    const own = site_add(this.network, 'yink.app', 1, () =>
      this.sites_say?.() ?? new Response(install_script))
    const github = site_add(this.network, 'github.com', 2, ({ url }) => {
      const other = this.sites_say?.()
      if (other !== undefined) return other
      const { pathname: asked_at } = new URL(url)
      if (this.releases_moved && asked_at.startsWith(releases)) {
        const location = `https://github.com${asked_at.replace(releases, releases_since)}`
        return new Response(null, { status: 301, headers: { location } })
      }
      const pathname = asked_at.replace(releases_since, releases)
      const app = /\/app-([0-9a-f]{64})\.pack$/.exec(pathname)?.[1]
      if (app !== undefined) {
        const found = this.packs.apps.find(({ id }) => id === app)
        return new Response(found?.bytes as BodyInit | undefined, { status: found ? 200 : 404 })
      }
      if (pathname === `${releases}/latest`) {
        const there = asked_at.replace('/latest', `/tag/v${this.newest}`)
        const location = `https://github.com${there}`
        return new Response(null, { status: 302, headers: { location } })
      }
      const [, asked] = /\/(latest|v[\d.]+)(?:\/download)?\/[\w-]+\.tar\.gz$/.exec(pathname) ?? []
      if (asked === undefined) return new Response('Not Found', { status: 404 })
      return new Response(`${asked === 'latest' ? this.newest : asked.slice(1)}\n`)
    })
    const service = {
      stop: () => {
        this.installing = true
        this.wanted = false
        this.server?.signal('SIGTERM')
      },
      start: () => {
        this.installing = false
        this.board_start_again()
      },
      running: () => this.server !== null && !this.server.gone,
    }
    this.mac.install('/bin/sh', installer_stand(this.packs, service))
    return [own, github]
  }

  computer(name: string, user: string): Computer {
    const address = `192.168.1.${this.hosts_count++}`
    const host = this.network.host_add(new Host(name, address, [`${name}.local`]))
    const made = new Computer(this.clock, this.network, host, prng_fork(this.prng, name), user)
    made.on_not_simulated = (what) => void this.not_simulated.add(what)
    return made
  }

  // Told of all that the board says, as text.
  on_text: ((text: string) => void) | null = null
  // Told of each view that is read, by its address.
  on_view: ((address: string, json: unknown) => void) | null = null

  // A device of someone's, with a browser on it.
  // Told of each browser as it comes.
  on_device: ((browser: Browser) => void) | null = null
  device(person: Person, kind: BrowserKind, name: string): Browser {
    return this.browser(person, this.computer(name, 'pad'), kind, `http://mac.local:${port}`)
  }

  browser(
    person: Person,
    computer: Computer,
    kind: BrowserKind,
    origin: string,
    site?: string,
  ): Browser {
    const file = '/Applications/Safari.app/Safari'
    if (computer.stand_at(file) === undefined) computer.install(file, { live: () => {} })
    const browser = new Browser(person, computer, kind, origin, site)
    const { roads } = this
    if (roads !== null) browser.road_make = (one) => roads.page(one)
    this.browsers.push(browser)
    this.on_device?.(browser)
    return browser
  }

  // Whose program it is. One of the computer's own, such as the board itself, is the person's.
  person_of(program: Program): Person {
    for (let at: Program | null = program; at !== null; at = at.parent) {
      const known = this.people.get(at) ?? this.pages.get(at)?.person
      if (known !== undefined) return known
    }
    return this.browser_of(program)?.person ?? this.you
  }

  // The browser a program is or was. One that was closed may have asked for something just before.
  browser_of(program: Program): Browser | undefined {
    return this.browsers.find(({ programs }) => programs.has(program))
  }

  person_is(program: Program, person: Person): void {
    this.people.set(program, person)
  }

  // Writing.

  mark(kind: string, author: Person, board: string | null, tried: string | null = null): Mark {
    return this.marks.make(kind, author, board, this.clock.elapsed_ms(), tried)
  }

  // Words with a new mark in them, plain ones in a calm moment.
  words(prng: Prng, mark: Mark, length_max: number, oddly = 0.3): string {
    if (length_max >= long_min && prng.chance(long_chance)) {
      return this.marks.long(mark, long_min * (length_max / long_min) ** prng.fraction())
    }
    return words(prng, mark.word, length_max, this.calm ? 0 : oddly)
  }

  // Said by a step of what it rightly asked for. In a calm moment it must have been done.
  works(
    what: string, answer: { ok: boolean; status: number; text: string; unmet?: boolean },
  ): void {
    // There is no more room for any: that is something wrong, which the board says by itself.
    const full = /"code":"\w+_full"/.test(answer.text)
    // The board stopped itself meanwhile, which is told by itself: nobody was there to answer.
    const stopped = answer.status === 0 &&
      this.clock.elapsed_ms() - this.gave_up_ms <= start_again_ms
    // From some networks there is no way to the computer (world/roads.ts looks at those).
    const judged = this.calm && !this.disturbed && !this.slots.away
    if (!judged || answer.ok || full || stopped || answer.unmet) return
    this.finding('the rest keeps working', `refused: ${what}`,
      `With nothing wrong, Yink did not do this: ${what}. It answered ${answer.status}.`,
      answer.text.slice(0, 1000))
  }

  // Lets a guest in, as asked for at a moment. The answer may come after the end of the program
  // that let them in, and of their time.
  guest_let_in(guest: Person, board: string, asked_ms: number): void {
    const until_ms = asked_ms <= this.ended_ms ? this.ended_ms : asked_ms + guest_ttl_ms + 1000
    guest.allow(board, asked_ms, until_ms)
  }

  // A board that is asked to go: what it is called is not looked at again.
  board_ending(id: string): void {
    this.slots.end(`board name ${id}`)
  }

  // It is gone, and with it the guests who were let in to it.
  board_ended(id: string): void {
    this.boards.delete(id)
    if (this.release_older()) this.boards_ended_older.add(id)
    const now_ms = this.clock.elapsed_ms()
    for (const { person } of this.browsers) if (person.kind === 'guest') person.end(now_ms, id)
  }

  note(line: string): void {
    if (this.log.length >= log_lines_max) return
    this.log.push(`${(this.clock.elapsed_ms() / 1000).toFixed(3)}s #${this.step} ${line}`)
  }

  // An old release can be present at the start of a run or after a rollback. Like findings,
  // count a comparison only while checking this release.
  comparison(name: Comparison): void {
    if (!this.compared.has(name) && !this.release_older()) this.compared.add(name)
  }

  // Null when it was found before. What an earlier release does wrong is noted only, but for what
  // people meet on the way from it to this one.
  finding(
    check: string, key: string, words: string, detail = '', whichever = false,
  ): Finding | null {
    if (this.release_older() && !whichever) {
      this.note(`release ${this.release()}: ${words}`)
      return null
    }
    const known = known_of(key, detail) ?? this.wrong
    if (known?.lasting) this.wrong = known
    const kept = this.findings.add({
      check, key, words, detail, at_ms: this.clock.elapsed_ms(), step: this.step,
      known: known?.words ?? null,
    })
    if (kept !== null) this.note(`FINDING ${words}`)
    return kept
  }

  // The board's program, kept running as launchd keeps it.

  // The release that is there now.
  release(): string {
    const { home } = this.place
    return version_in(this.mac, `${home}/current`) ?? version_in(this.mac, home) ?? version
  }

  // Before the run begins: another release is there, and this one is not known here yet.
  release_set(number: string): void {
    const { entries } = this.mac.files.find(this.place.home, 0, 'readdir').node!
    for (const name of [...entries!.keys()]) if (name !== 'data') entries!.delete(name)
    yink_install(this.mac, this.packs, number)
  }

  // Whether that is one of before: what is wrong with it is not looked for.
  release_older(): boolean {
    return older(this.release(), version)
  }

  // What the installer has each release told as it starts. Those up to 1.13.0 do not read their
  // settings: they are told where the boards are, but for one that lies in the folder itself.
  private told_env(): Record<string, string> {
    const { home, data, entry } = this.place
    const { PATH = '', HOME = '', TMPDIR = '', USER = '' } = this.mac.env
    // How many agents stay awake with nothing to do may be set where Yink is started.
    const set = Object.entries(this.mac.env).filter(([name]) => name.startsWith('TLDRAW_SYNC_'))
    const env = { PATH, HOME, TMPDIR, USER, ...Object.fromEntries(set) }
    if (entry === `${home}/lib/yink.mjs`) return env
    const old = this.release().startsWith('1.') && { BOARD_DATA_DIR: data }
    return { ...env, YINK_SETTINGS: `${home}/settings.json`, ...old }
  }

  board_start(): Program {
    assert(this.server === null || this.server.gone, 'one board runs at a time')
    const { home, entry } = this.place
    const release = this.release()
    const args = [entry, 'serve', ...(release.startsWith('1.') ? ['--port', String(port)] : [])]
    const board = this.mac.start(runtime_file(this.mac), args, {
      name: 'board', env: this.told_env(), cwd: home,
    })
    this.runs_now(board)
    return board
  }

  private runs_now(board: Program): void {
    this.wanted = true
    this.wrong = null
    this.server = board
    const release = this.release()
    this.note(`the board starts as process ${board.pid}${
      release === version ? '' : `, release ${release}`}${
      board.parent === null ? '' : `, by ${board.parent.name}`}`)
    this.runs.push({ at_ms: this.clock.elapsed_ms(), first: release.startsWith('1.') })
    if (this.release_older()) this.older_until_ms = Infinity
    else if (this.older_until_ms === Infinity) this.older_until_ms = this.clock.elapsed_ms()
  }

  // Until when an earlier release ran. What it did with a request is its own.
  older_until_ms = -Infinity
  // Each start of the board, and whether by a release of the first kind, which has another folder
  // for some of what it keeps.
  private readonly runs: { readonly at_ms: number; readonly first: boolean }[] = []

  // What happened to all that is kept since a change was made, in words for a finding's key.
  since(changed_ms: number): string {
    const cut = this.mac.power_cuts_ms.some((at_ms) =>
      at_ms >= changed_ms && at_ms - changed_ms <= written_ms_max)
    // One made while that release ran again, or before it did, is not where the other looks.
    const back = this.runs.some(({ first }, at) => first &&
      this.runs.slice(0, at).some((run) => !run.first) &&
      (this.runs[at + 1]?.at_ms ?? Infinity) > changed_ms)
    const all = [...(cut ? ['a power cut'] : []), ...(back ? ['going back to 1.13.0'] : [])]
    return all.length === 0 ? '' : `, after ${all.join(' and ')}`
  }

  // Starts it if it does not run, as the person would.
  board_start_again(): void {
    if (this.installing) return
    if (this.server === null || this.server.gone) this.board_start()
    // One that was told to end takes a moment over it, and another can start only after that.
    else if (this.server.told_to_end) {
      this.again_after = this.server
      this.wanted = true
    }
  }

  // The board that is to start again as soon as it has ended.
  private again_after: Program | null = null

  // The power goes. When it is back the person logs in, and launchd starts the board.
  power_cut(): void {
    this.mac.power_cut()
    this.stage.restart()
    this.installing = false
  }

  // The person restarts the computer. launchd starts the board once they are back.
  shut_down(): Promise<void> {
    this.wanted = false
    return new Promise((done) => this.mac.shut_down(() => {
      this.stage.restart()
      this.installing = false
      this.wanted = true
      done()
    }))
  }

  // The end of the run: every program stops, and nothing of it is waited for.
  end(): void {
    this.wanted = false
    this.mac.on_program_end = null
    const all = new Set([this.mac, ...this.browsers.map(({ computer }) => computer)])
    for (const computer of all) {
      for (const program of [...computer.programs.values()]) {
        program.finish({ code: null, signal: 'SIGKILL', error: null })
      }
    }
  }

  serving(): boolean {
    return this.server !== null && !this.server.gone &&
      this.network.port_owner(this.mac.host, port) === this.server
  }

  async board_up(most_ms = 120_000): Promise<boolean> {
    return this.clock.run_until(() => this.serving(), most_ms)
  }

  // Everybody on a computer may see which programs run on it, and with what words.
  private started(program: Program): void {
    const { name, parent, options: { argv } } = program
    for (const heard of [...this.starting]) heard(program)
    if (parent !== null) this.rates.did(parent, 'starts', name)
    // Some commands change a file themselves, and ask the board nothing.
    else if (name.startsWith('yink ')) this.writes?.push(`COMMAND ${argv.slice(1).join(' ')}`)
    // `yink start` starts the board itself, and leaves it to run.
    if (name === 'board' && parent !== null && this.server?.gone !== false) this.runs_now(program)
    const said = argv.join(' ')
    for (const [word, { what }] of this.secrets) {
      if (!said.includes(word)) continue
      this.finding('nobody sees what is not theirs', `secret among words: ${what} for ${name}`,
        `The ${what} is among the words ${name} is started with.`, said.slice(0, 1000))
    }
  }

  private ended(program: Program, { code, signal, error }: Program['ending'] & object): void {
    if (error !== null) this.ended_badly(program, error)
    if (program !== this.server) return
    // What it was asked and did not answer may be done or not.
    for (const ended of this.answered.values()) ended({ status: 0 })
    this.answered.clear()
    // Guests are let in for as long as it runs, and no longer.
    this.ended_ms = this.clock.elapsed_ms()
    for (const { person } of this.browsers) if (person.kind === 'guest') person.end(this.ended_ms)
    this.note(`the board ended: ${signal ?? code}`)
    const refusing = code !== null && code !== 0 && error === null
    if (refusing && this.served.has(program)) this.gave_up(program)
    else if (refusing) {
      const said = program.printed.err.trim().split('\n').at(-1) ?? ''
      this.starts_failed += 1
      this.note(`the board said: ${program.printed.err.trim()}`)
      if (this.trouble.damaged !== null) return
      if (this.starts_failed === starts_failed_max && !this.trouble.disk_full) {
        this.finding('the board comes back', `the board does not start: ${key_of(said)}`,
          `The board does not start again: "${key_of(program.printed.err.trim())}"`,
          `${program.printed.err}\n${this.served_by === null ? 'None served'
            : `Release ${this.served_by} served`} before, and ${this.release()} is to start now.`)
        // As the person would, having asked what to do: the file that says one runs is removed.
        this.mac.files.find(this.place.data, 0, 'repair').node?.entries?.delete('server.json')
      }
    } else this.starts_failed = 0
    // Not what the power or a signal took away: launchd starts that again, after a while.
    const at_once = this.again_after === program && code !== null
    this.again_after = null
    if (!this.wanted || code === 0 && !at_once) return
    this.clock.after(at_once ? 0 : start_again_ms, null, () => {
      if (this.wanted && this.server === program) this.board_start()
    })
  }

  // It served the board and ended itself, by an error it found in its own state. After a disk that
  // failed it does so on purpose, to begin again from what is really on it.
  private gave_up(program: Program): void {
    if (this.trouble.disk_full || this.trouble.damaged !== null) return
    if (program.name === 'board') this.gave_up_ms = this.clock.elapsed_ms()
    const { err } = program.printed
    const at = err.lastIndexOf('Error: ')
    const stack = err.slice(err.lastIndexOf('\n', at) + 1)
    const where = this.packs.command.where(stack)
    const place = where.find((line) => !line.includes('assert.ts')) ?? ''
    const words = stack.split('\n')[0] ?? ''
    this.finding('no program falls over',
      `${program.name} gave up: ${key_of(words)} at ${place.split(':')[0]}`,
      `The ${program.name} stopped itself while it served: ${key_of(words)}`,
      `${words}\n${where.join('\n')}\n${stack.slice(0, 1500)}`)
  }

  // Something nobody caught ended a program. That is wrong whatever came before.
  private ended_badly(program: Program, error: unknown): void {
    // Where the disk is full or fails, a program may refuse to begin. One that runs goes on.
    if (this.trouble.disk_full && !this.served.has(program)) return
    const stack = error instanceof Error ? error.stack ?? error.message : String(error)
    const where = [...this.packs.command.where(stack), ...this.packs.picture_thread.where(stack)]
    const place = where.find((line) => line.startsWith('src/') && !line.includes('assert.ts')) ?? ''
    // A program that is not Yink's may miss what the one that started it took away as it ended.
    if (place === '' && program.options.parent?.gone === true) return
    const words = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    this.finding('no program falls over',
      `${program.name} fell over: ${key_of(words)} at ${place.split(':')[0]}`,
      `The ${program.name} ended by an error nobody caught: ${key_of(words)}`,
      `${words}\n${where.join('\n')}\n${stack.slice(0, 1500)}`)
  }

  // Looking on.

  // For whom the board asked itself, as for a device at the end of a channel.
  private readonly carried = new WeakMap<Sent, Person>()

  private request(from: Place, request: Request, about: Sent): void {
    const program = from.owner as Program
    // What a browser asks by itself, and no page of it, are the steps of a run.
    const place = `${request.method} ${request.url}`
    if (program.name !== 'browser') this.rates.did(program, 'asks', place)
    if (!(about.to instanceof Program)) return
    this.rates.asked_of(about.to)
    const { roads } = this
    if (roads?.others(about.to)) return
    const carried = roads?.carried_for(from, request.url, request.headers.get('cookie')) ?? null
    if (carried !== null) this.carried.set(about, carried)
    const by = carried ?? this.person_of(program)
    const url = new URL(request.url)
    const kept: Recorded = {
      by, method: request.method, path: url.pathname + url.search,
      headers: Object.fromEntries(request.headers), body: null, pid: program.pid,
    }
    if (this.serving()) {
      this.served.add(this.server!)
      this.served_by = this.release()
    }
    // A command is given by an agent or a person, whoever's name it goes by.
    const given = by.kind === 'agent' || /^yink (?!agent-host)/.test(program.name)
    if (given && request.method !== 'GET' &&
      (!tells_of_itself.test(url.pathname) || changes_members.test(program.name))) {
      this.agents_did += 1
    }
    const effect = (by.kind === 'you' || by.kind === 'agent') && request.method !== 'GET'
      ? this.effects.find(({ path }) => path === url.pathname) : undefined
    // How it was answered may be known before its body is read here.
    let answer: { status: number } | null = null
    let ended: ((answer: { status: number }) => void) | null = null
    if (effect !== undefined) {
      this.answered.set(about, (given) => {
        answer = given
        ended?.(given)
      })
    }
    const at_ms = this.clock.elapsed_ms()
    void request.clone().arrayBuffer().then((body) => {
      const recorded = body.byteLength === 0 ? kept : { ...kept, body: new Uint8Array(body) }
      // Whoever began it may be the person no more once the last of it has come.
      const still = carried !== null || this.person_of(program) === by
      if (body.byteLength > 0 && body.byteLength < body_read_max) {
        const text = Buffer.from(body).toString('latin1')
        const theirs = by.kind === 'you' && still
        for (const mark of this.marks.in(text)) {
          if (theirs) mark.tried = null
          // Whoever sends a word knows it: that it comes back in the answer tells them nothing.
          mark.readers.add(by)
          long_given(mark, text)
        }
      }
      this.asked_kept.add(recorded)
      if (request.method !== 'GET') this.writes?.push(written(recorded))
      const slot = effect?.slot(json_of(recorded.body) ?? {}, url) ?? null
      if (slot === null) return
      ended = this.slots.write(slot.name, slot.read, slot.value, at_ms)
      if (answer !== null) ended(answer)
    }, () => {})
  }

  private sent(to: Place, about: Sent, bytes: string | Uint8Array): void {
    if (!(about.to instanceof Program) || this.roads?.others(about.to)) return
    const reader = this.carried.get(about.asked ?? about) ?? this.person_of(to.owner as Program)
    const at_ms = this.clock.elapsed_ms()
    const where = `${about.method} ${about.url.replace(/^\w+:\/\/[^/]+/, '')}`
    if (bytes.length === 0 && about.status !== null) {
      this.answered.get(about)?.({ status: about.status })
      this.answered.delete(about)
      if (about.status >= 500) this.answered_badly(where, about)
      else if (not_understood.has(about.status)) this.asked_badly(to.owner as Program, where, about)
      if (reader.kind === 'you' && about.status !== 404 && about.status !== 405) {
        const address = where.replace(/\?.*/, '')
        const tally = this.answers.get(address) ?? { granted: 0, refused: 0 }
        this.answers.set(address, tally)
        tally[about.status < 400 ? 'granted' : 'refused'] += 1
      }
    }
    let text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('latin1')
    if (typeof bytes !== 'string' && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      try {
        text = Buffer.from(Bun.gunzipSync(new Uint8Array(bytes))).toString('latin1')
      } catch {
        // A piece of something compressed.
      }
    }
    const error = this.errors.get(about)
    if (error !== undefined && bytes.length > 0) {
      error.detail = `answered: ${text.slice(0, 300)}\n${error.detail}`
      error.known ??= known_of(error.key, error.detail)?.words ?? null
      if (for_people.test(text)) error.known ??= 'A person is told to write something else.'
      this.errors.delete(about)
    }
    if (bytes.length === 0 && about.headers !== null) {
      text = [...about.headers].map((pair) => pair.join(': ')).join('\n')
      if (about.status === 200) this.framed_check(where, about.headers)
    }
    this.on_text?.(text)
    for (const mark of this.marks.in(text)) this.seen(reader, mark, at_ms, where)
    if (reader.kind === 'agent' && bytes.length > 0) handed_look(this, where, bytes)
    if (reader.kind === 'you') return
    for (const [word, { what, readers }] of this.secrets) {
      if (readers.has(reader) || !text.includes(word)) continue
      this.finding('nobody sees what is not theirs', `secret sent: ${what} to ${reader.kind}`,
        `The ${what} was sent to ${reader.name}.`, `${where}\n${text.slice(0, 1000)}`)
    }
  }

  // Words given to a program by another way than the network, such as its input.
  told(reader: Person, text: string, where: string): void {
    const at_ms = this.clock.elapsed_ms()
    for (const mark of this.marks.in(text)) this.seen(reader, mark, at_ms, where)
  }

  private seen(reader: Person, mark: Mark, at_ms: number, where: string): void {
    if (reader.kind !== 'you') this.sightings.push({ reader, mark, at_ms, where })
    else if (mark.tried !== null && !may_write(mark)) {
      this.finding('nobody changes what is not theirs',
        `shown: tried by ${mark.author.kind} at ${mark.tried}`,
        `Words sent by ${mark.author.name} to ${mark.tried} are shown to the person.`,
        `${mark.word} in the answer to ${where}`)
    }
  }

  // What was sent to an address last.
  private asked_last(where: string): string {
    const last = this.asked.filter(({ method, path }) => where === `${method} ${path}`).at(-1)
    return Buffer.from(last?.body?.slice(0, 1000) ?? '').toString()
  }

  // An error of the server's own is never the right answer, but to a disk that is full.
  private answered_badly(where: string, about: Sent): void {
    if (this.trouble.disk_full || this.trouble.damaged !== null) return
    // A link that somebody put in the place of a folder of Yink's is refused.
    if (about.status === 503 && this.slots.away) return
    // It says so of itself while it ends. Others say it of themselves, or that it is not there.
    if (about.to instanceof Program && (about.to.told_to_end || !is_yink(about.to))) return
    const said = this.server?.printed.err.trim().split('\n').slice(-12).join('\n') ?? ''
    const path = where.replace(/\?.*/, '')
    if (errors_meant.some(([status, meant]) => about.status === status && path === meant)) return
    const { message = '', stack = '' } = about.failed instanceof Error ? about.failed : {}
    const thrown = message === '' ? '' : `: ${key_of(message)}`
    const mended = this.trouble.mended.map((file) => `${file} was damaged before, and put right.\n`)
    const made = this.finding('no error of the server’s own', `${about.status} ${path}${thrown}`,
      `The server answered ${about.status} to ${path}${thrown}`,
      `${where}\n${this.packs.command.where(stack).join('\n')}\n${mended.join('')}` +
      `${this.asked_last(where)}\n` +
      `The board said last:\n${said}`)
    if (made !== null) this.errors.set(about, made)
  }

  // A page of Yink's own asks only what the computer understands.
  private asked_badly(program: Program, where: string, about: Sent): void {
    if (!this.pages.has(program) || this.release_older()) return
    // One whose date is wrong is told to look at it.
    const off_ms = program.computer.date_ms() - this.mac.date_ms()
    if (Math.abs(off_ms) > date_off_ms_max) return
    const path = where.replace(/\?.*/, '')
    const made = this.finding('a page asks what is understood',
      `${about.status} to a page: ${path}`,
      `The computer does not understand what a page of Yink’s own asks: ${about.status} ` +
      `to ${path}`, where)
    if (made !== null) this.errors.set(about, made)
  }

  // Else any site can show a page of Yink's inside its own, under words that make people press.
  private framed_check(where: string, headers: Headers): void {
    if (!headers.get('content-type')?.startsWith('text/html') || this.release_older()) return
    if (/frame-ancestors/.test(headers.get('content-security-policy') ?? '')) return
    if (headers.has('x-frame-options')) return
    const path = where.replace(/\?.*/, '').replace(/(\/s\/).+/, '$1…')
    this.finding('nobody changes what is not theirs', `a page others may frame: ${path}`,
      `Any site may show ${path} inside a page of its own.`, where)
  }

  // Whether a text holds a secret that a person was never given.
  secrets_in(text: string, person: Person): boolean {
    return person.kind !== 'you' && [...this.secrets].some(([word, { readers }]) =>
      !readers.has(person) && text.includes(word))
  }

  secret(word: string, what: string, ...readers: Person[]): void {
    assert(word.length >= 16, 'a secret is long enough to know when seen')
    const known = this.secrets.get(word)
    if (known === undefined) this.secrets.set(word, { what, readers: new Set(readers) })
    else for (const reader of readers) known.readers.add(reader)
  }

  // What others were sent, against who may see what. Asked late, once it is known when each right
  // began and ended.
  sightings_check(): void {
    for (const { reader, mark, at_ms, where } of this.sightings.splice(0)) {
      const why = refused(reader, mark, at_ms)
      // What an earlier release sent is its own.
      if (why === null || at_ms < this.older_until_ms) continue
      const path = where.replace(/\?.*/, '')
      this.finding('nobody sees what is not theirs', this.lasts_asleep(reader, mark, at_ms)
        ? 'a right goes on, as the clock stood still in a sleep'
        : `seen: ${mark.kind} by ${reader.kind} at ${path}`,
        `Words of a ${mark.kind} reached ${why}, in the answer to ${path}.`,
        `${mark.word} by ${mark.author.name}, board ${mark.board}, sent at ${at_ms} ms in ${
          where}. Rights: ${JSON.stringify(reader.rights)}`)
    }
  }

  // Whether a right that ended still goes on by the clock of Yink's own computer.
  private lasts_asleep({ rights }: Person, { board }: Mark, at_ms: number): boolean {
    return rights.some(({ board: where, from_ms, until_ms }) =>
      (where === 'all' || where === board) && until_ms < at_ms &&
      at_ms - this.mac.stood_between(from_ms, at_ms) <= until_ms)
  }

  // While a calm step does wrong things of its own, and judges by itself what comes of them.
  disturbed = false

  // Asking the board something as the person at the computer, and reading what it says.

  // `typed` is what the person types at its terminal, when they run it in one.
  async command(
    args: string[], input: string | null = null, typed?: string[],
    more: Record<string, string> = {},
  ): Promise<{
    code: number | null; out: string; err: string; json: Record<string, any> | null
  }> {
    const program = this.mac.start(runtime_file(this.mac), [this.place.entry, ...args], {
      name: `yink ${args[0] ?? ''}`, env: { ...this.mac.env, ...this.told_env(), ...more },
      stdin: typed !== undefined ? 'terminal' : input === null ? 'none' : 'open',
      ...(typed !== undefined && { typed }),
    })
    if (input !== null) {
      this.clock.after(1, program, () => {
        program.input(Buffer.from(input))
        program.input(null)
      })
    }
    return new Promise((resolve) => {
      program.on_end.add(({ code }) => this.clock.after(0, null, () => {
        const { out, err } = program.printed
        let json = null
        try {
          json = JSON.parse(out) as Record<string, any>
        } catch {
          // Said in words.
        }
        resolve({ code, out, err, json })
      }))
    })
  }

  // A request nobody answers. One that asks to be held until something happens says so itself.
  late_check(): void {
    const since_ms = this.clock.elapsed_ms() - answer_ms_max
    for (const { url, from, to } of this.network.askings_old(since_ms)) {
      const slept = [from, to].some(({ owner }) => owner instanceof Program &&
        (owner.stands_still || owner.computer.asleep_until_ms > since_ms))
      if (slept) continue
      const { pathname, searchParams } = new URL(url)
      if ([...searchParams.keys()].some((name) => /wait|since|after/.test(name))) continue
      this.finding('every request is answered', `never answered: ${pathname}`,
        `A request to ${pathname} was not answered within a minute.`, url)
    }
  }
}
