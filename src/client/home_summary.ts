// What Home says before it lists anything: what came since the person was last here, and how
// the agents stand, in two plain sentences, so status is known without asking. And which of
// the waiting answers the person has opened already, to fold into one line.

import { assert } from '../shared/assert'
import { agent_pace, type AgentNow } from '../shared/board_agents_now'
import { ask_wants_yes, type Ask } from '../shared/board_asks'
import { ago_words } from './home_latest'

const seen_key = 'yink.home.seen'

// When this device last opened Home; null on its first visit or without storage.
export function home_seen_read(storage: () => Storage | null = () => window.localStorage) {
  try {
    const kept = Number(storage()?.getItem(seen_key) ?? Number.NaN)
    return Number.isSafeInteger(kept) && kept > 0 ? kept : null
  } catch {
    return null
  }
}

export function home_seen_keep(
  now_ms: number,
  storage: () => Storage | null = () => window.localStorage,
): void {
  assert(Number.isSafeInteger(now_ms) && now_ms > 0, 'a visit is a time')
  try {
    storage()?.setItem(seen_key, String(now_ms))
  } catch {
    // Without storage, each visit is a first.
  }
}

const numbers = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']

const count_words = (count: number) => numbers[count] ?? String(count)

// Names as said aloud: one, two with and, more with commas, past three how many others.
export function names_words(names: readonly string[]): string {
  const unique = [...new Set(names)]
  assert(unique.length > 0, 'someone is named')

  if (unique.length > 3) return `${unique.slice(0, 2).join(', ')} and ${unique.length - 2} others`
  if (unique.length === 1) return unique[0]!

  return `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`
}

const clock = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' })

// When the person was last here: the time today, else the day.
function seen_words(seen_ms: number, now_ms: number): string {
  const today = new Date(now_ms).toDateString() === new Date(seen_ms).toDateString()
  return today ? `at ${clock.format(seen_ms)}` : ago_words(seen_ms, now_ms)
}

const asked = (ask: Ask) => ask.state === 'attention' || ask_wants_yes(ask)
const when = (ask: Ask) => ask.ended_ms ?? ask.at_ms

// What waits on the person, as one sentence: what came since the last visit, by who, else how
// much waits.
export function since_words(waiting: readonly Ask[], seen_ms: number | null, now_ms: number) {
  const questions = waiting.filter(asked)
  const answers = waiting.filter((ask) => !asked(ask))

  if (seen_ms === null) {
    if (waiting.length === 0) return 'Nothing waits for you.'

    const parts = [
      questions.length > 0 &&
        `${count_words(questions.length).toLowerCase()} ${plural(questions.length, 'question')}`,
      answers.length > 0 &&
        `${count_words(answers.length).toLowerCase()} ${plural(answers.length, 'answer')}`,
    ].filter(Boolean)
    const said = `${parts.join(' and ')} ${waiting.length === 1 ? 'waits' : 'wait'} for you.`
    return said.charAt(0).toUpperCase() + said.slice(1)
  }

  const fresh = waiting.filter((ask) => when(ask) > seen_ms)
  const seen = seen_words(seen_ms, now_ms)

  if (fresh.length === 0) return `Nothing new since you were here ${seen}.`

  const since = `Since you were here ${seen}`

  const who = (asks: readonly Ask[]) => names_words(asks.map((ask) => ask.who ?? 'An agent'))
  const fresh_questions = fresh.filter(asked)
  const fresh_answers = fresh.filter((ask) => !asked(ask))
  const parts = [
    fresh_questions.length > 0 && `${who(fresh_questions)} asked you something`,
    fresh_answers.length > 0 && `${who(fresh_answers)} answered`,
  ].filter(Boolean)
  return `${since}, ${parts.join(' and ')}.`
}

const plural = (count: number, word: string) => (count === 1 ? word : `${word}s`)

// How the agents stand, as one sentence: how many are at work, and who has gone quiet.
export function work_words(working: readonly AgentNow[], now_ms: number): string {
  if (working.length === 0) return 'Nobody is at work.'

  const quiet = working.filter((agent) => agent_pace(agent, now_ms) === 'quiet')
  const count = working.length
  const are = count === 1 ? 'is' : 'are'
  const at_work = `${count_words(count)} ${plural(count, 'agent')} ${are} at work.`

  if (quiet.length === 0) return at_work

  const names = names_words(quiet.map((agent) => agent.name))
  return quiet.length === 1
    ? `${at_work} ${names} has gone quiet for ${ago_words(quiet[0]!.step_ms, now_ms)}.`
    : `${at_work} ${names} have gone quiet.`
}

// The agents at work as Home lists them: those quiet so long they may be stuck first, then the
// longest at it.
export function agents_listed(working: readonly AgentNow[], now_ms: number): AgentNow[] {
  const quiet = (agent: AgentNow) => (agent_pace(agent, now_ms) === 'quiet' ? 0 : 1)
  return [...working].sort((a, b) => quiet(a) - quiet(b) || a.since_ms - b.since_ms)
}

export type Waiting = {
  // Questions, and answers this device has yet to open, newest first.
  readonly open: readonly Ask[]

  // Answers opened here but not yet ticked checked: folded into one line.
  readonly opened: readonly Ask[]
}

export function waiting_split(waiting: readonly Ask[], unread: (ask: Ask) => boolean): Waiting {
  const open = waiting.filter((ask) => asked(ask) || unread(ask))
  const opened = waiting.filter((ask) => !open.includes(ask))
  assert(open.length + opened.length === waiting.length, 'each ask is listed once')
  return { open: [...open.filter(asked), ...open.filter((ask) => !asked(ask))], opened }
}
