// Agents are asked, left alone, asked again and left for days, and each is awake, asleep or gone
// as the documentation says. Of all boards the three that were at work last stay awake. The others
// fall asleep after half an hour, or two when their answer is not read. One that sleeps wakes when
// it is asked, goes on with the same conversation, and answers once, and nobody else wakes for it.
// After two days without work all but the last five go, and those with an unread answer after
// seven.

import { ledger_of, type Agent } from '../../agents/ledger'
import { untroubled } from '../../agents/untroubled'
import { uuid_v7 } from '../../agents/commands_canvas'
import { pick, pick_weighted } from '../../outside/chance'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import {
  agent_start, chat_read, ended, looked, request_noted, type Chat, type Item,
} from '../agents/life'
import { boards_list } from '../boards'
import { hears_gone } from '../agents/causes'
import { floor } from '../agents/rest'
import {
  day_ms, gone_by, hour_ms, minute_ms, moment, restarted, time_passes, work_begins,
  type Moment, type Way,
} from './common'

const agents_wanted = { least: 3, most: 8 } as const
const rounds = { least: 4, most: 9 } as const
const sleeps_ms = 30 * minute_ms
const unread_ms = 2 * hour_ms
const goes_ms = 2 * day_ms
const unread_goes_ms = 7 * day_ms
// Each is looked after once a minute, and has a moment to end.
const late_ms = 8 * minute_ms
// Of two that were at work this close together either may count as the later one.
const close_ms = 2 * minute_ms
// Those asleep are looked after more seldom.
const looked_after_ms = 100 * minute_ms
const boards_max = 3

type One = {
  readonly agent: Agent
  readonly board: string
  readonly id: string
  readonly label: string
  // When it was at work last, and since when the board was there all the time.
  last: Moment
  // Whether it did something for the person since the story began. What one that was only started
  // counts for is said nowhere.
  worked: boolean
  talk: { readonly id: string; readonly how: string } | null
}

const runs = ({ hosts }: Agent) => [...hosts].some((host) => !host.gone)

class Rest {
  // The one that was at work last comes first.
  order: One[] = []
  // Once the board stopped, all that have nothing to do may sleep.
  stopped: Moment | null = null
  // Who set up the computer may have chosen how many stay awake, and how many stay at all.
  private readonly warm: number
  private readonly kept: number
  private readonly ledger
  private readonly asked = new Set<string>()
  private handed_count = 0

  constructor(readonly world: World, private readonly prng: Prng) {
    this.ledger = ledger_of(world)
    this.warm = floor(world, 'WARM')
    this.kept = floor(world, 'KEPT')
    this.handed_count = this.ledger.handed.length
  }

  private floors = () => `${this.warm} stay awake, ${this.kept} stay`

  tell(what: string, words: string, one: One | null, more: unknown = ''): void {
    const { world, order } = this
    const about = order.map(({ board, label, agent, last }, at) =>
      `${at + 1}. ${label} on ${board}, ${runs(agent) ? 'awake' : 'asleep'}, at work ${
        ((world.clock.elapsed_ms() - last.ms) / minute_ms).toFixed(1)} minutes ago`)
    world.finding('agents are awake, asleep or gone as is said', `agents: ${what}`, words,
      `${one === null ? '' : `${one.label} on ${one.board}\n`}${
        typeof more === 'string' ? more : JSON.stringify(more).slice(0, 1500)}\n${
        about.join('\n')}`)
  }

  // Whether somebody else gave an agent something to do meanwhile.
  others(): boolean {
    const { handed } = this.ledger
    const all = handed.slice(this.handed_count)
    this.handed_count = handed.length
    return all.some(({ id }) => !this.asked.has(id))
  }

  worked(one: One, asked = true): void {
    one.last = moment(this.world)
    one.worked ||= asked
    this.order = [one, ...this.order.filter((other) => other !== one)]
    this.talks(one)
  }

  // What it goes on with now, held against what it went on with before.
  private talks(one: One): void {
    const { ledger, world } = this
    const program = [...ledger.ais].filter((ai) => !ai.gone && ai.parent !== null &&
      one.agent.hosts.has(ai.parent) && ledger.talks.has(ai) && !drawer(ai)).at(-1)
    const now = program === undefined ? null : ledger.talks.get(program)!
    if (now === null) return
    const before = one.talk
    one.talk = now
    if (before === null || world.release_older()) return
    if (before.id !== now.id) {
      this.tell('one that woke has another conversation',
        'An agent that slept goes on with a new conversation, and knows nothing of before.', one,
        `${before.id}, now ${now.id}`)
    } else if (before.how !== now.how) {
      const chosen = [...one.agent.hosts][0]?.options.argv.includes('--model') === true
      this.tell(`one that woke thinks otherwise${chosen ? '' : ', nobody chose how it thinks'}`,
        'An agent that slept is another model now, or thinks harder or less, and nobody said so.',
        one, `${before.how}, now ${now.how}`)
    }
  }

  async comes(board: string): Promise<void> {
    const { ledger, world, prng } = this
    const before = new Set(ledger.agents.values())
    const old = (await chat_read(world.stage, board))?.members?.map(({ id }) => id) ?? []
    await agent_start(world, prng, world.stage, board)
    const { members = [] } = await chat_read(world.stage, board) ?? {}
    for (const agent of ledger.agents.values()) {
      const member = members.find(({ id }) => id === ledger.member(agent))
      if (before.has(agent) || agent.board !== board || member === undefined) continue
      if (old.includes(member.id)) continue
      const { id, label } = member
      const last = moment(world)
      this.worked({ agent, board, id, label, last, worked: false, talk: null }, false)
    }
    for (const { id } of ledger.handed.slice(this.handed_count)) this.asked.add(id)
  }

  // Something is said on a board, to one by its name or to nobody, and answered by who should.
  async asks(board: string, to: One | null): Promise<void> {
    const { world, prng, order } = this
    const { stage } = world
    const well = untroubled(world)
    const awake = order.filter(({ agent }) => runs(agent))
    const own = order.filter((one) => one.board === board)
    const mark = world.mark('request', stage.person, board)
    const text = `${to === null ? '' : `@${to.label} `}${world.words(prng, mark, 200)}`
    const request_id = uuid_v7(prng, stage.computer.date_ms())
    const told = request_noted(world, { board, request_id, mark })
    const answer = await stage.ask(`/api/whiteboard/event/v2?session=${board}`,
      { json: { kind: 'sketch_notify', request_id, text, include_sketch: false } })
    told(answer)
    const id = answer.json?.id as string | undefined
    if (id === undefined) return void world.works('ask an agent', answer)
    this.asked.add(id)
    let item: Item | undefined
    await looked(world, stage, board, ({ items }) => {
      item = items?.find((one) => one.id === id)
      return item !== undefined && ended(item)
    })
    if (!well()) return
    const by = own.find((one) => one.id === item?.claim?.id) ?? null
    if (item === undefined || item.state !== 'updated') {
      const slept = to !== null && !awake.includes(to) ? 'one that slept' : 'one'
      return this.tell(`${slept} does not answer`,
        'An agent that is there or asleep does not answer what it is asked.', to, item)
    }
    if (to !== null && by !== to) {
      this.tell('another answers', 'What was asked of one agent is answered by another.', to, item)
    }
    if (to === null && by !== null) this.chosen(own, awake, by)
    if (by !== null) this.worked(by)
    await settled(world, 5000)
    const woken = order.filter((one) => one !== by && one !== to && !awake.includes(one) &&
      runs(one.agent))
    if (woken.length > 0 && well()) {
      this.tell('one wakes that nobody asked', 'An agent that sleeps wakes, and nobody asked it.',
        woken[0]!)
    }
  }

  // What names nobody goes to one that is awake, and wakes the last at work where all sleep.
  private chosen(own: readonly One[], awake: readonly One[], by: One): void {
    if (awake.includes(by)) return
    if (own.some((one) => awake.includes(one))) {
      this.tell('one is woken while another is awake',
        'What names nobody wakes an agent, though another of the board is awake.', by)
    } else if (own[0] !== by && own[0] !== undefined) {
      this.tell('another than the last at work is woken',
        'Where all agents of a board sleep, what names nobody wakes another than the last at work.',
        by, own[0].label)
    }
  }

  // How each is, as the board tells and as its programs are.
  async looks(): Promise<void> {
    const { world, order } = this
    if (this.others() || !world.serving()) return void (this.order = [])
    const chats = new Map<string, Chat>()
    for (const { id } of (await boards_list(world.stage)).sessions) {
      const chat = id === 'default' ? null : await chat_read(world.stage, id)
      if (chat !== null) chats.set(id, chat)
    }
    const own = new Set(order.map(({ board, label }) => `${board} ${label}`))
    const awake: One[] = []
    const here: One[] = []
    // Those that were there before may have been at work later than any of these.
    const strange = { awake: 0, here: 0 }
    for (const [board, chat] of chats) for (const label of chat.listening ?? []) {
      const one = order.find((some) => some.board === board && some.label === label)
      const sleeps = chat.sleeping?.includes(label) === true
      if (one !== undefined) {
        here.push(one)
        if (!sleeps) awake.push(one)
        this.is_shown(one, !sleeps, chat)
      } else if (!own.has(`${board} ${label}`)) {
        strange.here += 1
        if (!sleeps) strange.awake += 1
      }
    }
    for (const one of order) {
      const later = order.filter((other) => other !== one &&
        other.last.ms > one.last.ms - close_ms).length
      if (here.includes(one)) this.may_sleep(one, later + strange.awake, awake.includes(one))
      else this.may_go(one, later + strange.here)
    }
    this.too_many(awake, here)
    this.order = order.filter((one) => here.includes(one))
  }

  private is_shown(one: One, awake: boolean, { listening, sleeping, members }: Chat): void {
    if (awake === runs(one.agent)) return
    this.tell(awake ? 'one is shown awake that has ended' : 'one is shown asleep that runs',
      'The board shows an agent otherwise than it is.', one, { listening, sleeping, members })
  }

  private may_go(one: One, at: number): void {
    if (at < this.kept && one.worked) {
      const since = this.stopped !== null && this.stopped.ms >= one.last.ms
      // What a board without an agent awake keeps of their work may be another thing.
      const slept = this.order.every(({ board, agent }) => board !== one.board || !runs(agent))
      const cause = since ? ', the board started again since'
        : slept ? ', all of its board slept' : ''
      this.tell(`one of the last at work is gone${cause}`,
        'One of the few agents that were at work last has left its board.', one, this.floors())
    } else if (gone_by(this.world, one.last, goes_ms) === false) {
      this.tell('one goes too soon', 'An agent has left less than two days after its work.', one)
    }
  }

  private may_sleep(one: One, at: number, awake: boolean): void {
    // Once the board had stopped, none of them has to be awake before it was asked again.
    const { world, stopped } = this
    if (awake || stopped !== null && stopped.ms >= one.last.ms) return
    if (at < this.warm && one.worked) {
      this.tell('one of the last at work sleeps',
        'One of the few agents that were at work last is asleep.', one, this.floors())
    } else if (gone_by(world, one.last, sleeps_ms) === false) {
      this.tell('one sleeps too soon',
        'An agent sleeps less than half an hour after its work.', one)
    }
  }

  // Which of them stay is looked at above. Here only how many do.
  private too_many(awake: readonly One[], here: readonly One[]): void {
    const { world, warm, kept } = this
    const idle = awake.filter(({ last }) => gone_by(world, last, unread_ms + late_ms) === true)
    if (idle.length > warm) {
      this.tell('more stay awake than are kept ready',
        `${idle.length} agents are awake after hours without work, and ${warm} are kept ready.`,
        idle[0]!)
    }
    const long = here.filter(({ last }) =>
      gone_by(world, last, unread_goes_ms + 2 * hour_ms) === true)
    if (long.length <= kept) return
    this.tell('more stay than are kept',
      `${long.length} agents are there after more than seven days without work, and ${
        kept} are kept.`, long[0]!)
  }
}

// A helper that draws has a conversation of its own.
const drawer = ({ options: { argv } }: Program) =>
  argv.some((word) => word.includes('You are the drawer'))

// How long nobody is there, and whether the computer sleeps meanwhile: often for a little less than
// what the documentation names, or for a little more.
const breaks: readonly (readonly [readonly [number, Way], number])[] = [
  [[sleeps_ms / 3, 'awake'], 1.5], [[sleeps_ms - 5 * minute_ms, 'awake'], 2.5],
  [[sleeps_ms + late_ms, 'awake'], 3.5], [[unread_ms + sleeps_ms, 'awake'], 4],
  [[14 * hour_ms, 'asleep'], 1.5], [[goes_ms - 6 * hour_ms, 'asleep'], 1.5],
  [[goes_ms + hour_ms, 'asleep'], 2], [[unread_goes_ms + day_ms, 'asleep'], 1.5],
]

async function left_alone(rest: Rest, prng: Prng): Promise<void> {
  const { world } = rest
  const [ms, way] = pick_weighted(prng, breaks)
  await time_passes(world, ms, way)
  // Then it is used for a while, in which each is looked after.
  if (way === 'asleep') await time_passes(world, prng.chance(0.7) ? looked_after_ms : 1, 'awake')
  await settled(world, 2 * minute_ms)
  await rest.looks()
}

export async function rest_story(
  world: World, prng: Prng, boards: readonly string[],
): Promise<void> {
  const ledger = ledger_of(world)
  const some = boards.slice(0, boards_max)
  const rest = new Rest(world, prng)
  const well = untroubled_but_asleep(world)
  const work = work_begins(world)
  ledger.only_answers = true
  try {
    for (let left = prng.between(agents_wanted.least, agents_wanted.most); left > 0; left -= 1) {
      await rest.comes(pick(prng, some))
    }
    for (let left = prng.between(rounds.least, rounds.most); left > 0; left -= 1) {
      if (!well() || rest.order.length === 0 || work.over()) return
      const what = pick_weighted(prng, [['ask', 4], ['alone', 5], ['restart', 0.7]] as const)
      if (what === 'alone') await left_alone(rest, prng)
      else if (what === 'restart') {
        await restarted(world, prng)
        rest.stopped = moment(world)
        await settled(world, 2 * minute_ms)
      } else {
        const one = pick(prng, rest.order)
        await rest.asks(one.board, prng.chance(0.75) ? one : null)
      }
    }
  } finally {
    ledger.only_answers = false
  }
}

// No program of an agent fell over by itself.
function untroubled_but_asleep(world: World): () => boolean {
  const { mac } = world
  const count = mac.ended_count
  return () => world.serving() && mac.trouble === null && !hears_gone(world) &&
    !mac.ended.slice(count - mac.ended_count || mac.ended.length).some(({ program, ending }) =>
      ending.code === 1 && program.options.argv.includes('agent-host'))
}
