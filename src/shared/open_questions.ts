import type { AgentMessage } from './board_chat'
import { chat_of, chats_heard, type Joined, type Who } from './board_news'
import { answer_asks, drawn_asks, type DrawnAsk } from './drawn_asks'
import { event_kind_retired, event_state_terminal, type BoardEvent } from './whiteboard'
import { assert } from './assert'

export type OpenQuestion = {
  readonly seq: number
  readonly chat: string | null
  readonly at_ms: number
  readonly asks: readonly DrawnAsk[]
  readonly event: BoardEvent | null
  readonly said: AgentMessage | null
}

const person_said = (event: BoardEvent): boolean =>
  event.asked === undefined &&
  event.agent_sent !== true &&
  event.guest_name === undefined &&
  event.workflow === undefined &&
  !event_kind_retired(event.kind)

function event_question(event: BoardEvent, chat: () => string | null): OpenQuestion | null {
  const { answer_seq: seq, message } = event
  if (event.state !== 'updated' || seq === undefined || message === undefined) return null
  if (event_kind_retired(event.kind)) return null

  const drawn = drawn_asks(message)
  const asks = event.asked !== undefined ? drawn : (answer_asks(message) ?? [])
  if (asks.length === 0) return null

  assert(event_state_terminal(event.state), 'an answer asks once it is whole')
  const at_ms = event.answered_at_ms ?? event.created_at_ms
  return { seq, chat: chat(), at_ms, asks, event, said: null }
}

function said_question(said: AgentMessage, chat: () => string | null): OpenQuestion | null {
  const asks = answer_asks(said.text)
  if (asks === null) return null

  assert(asks.length > 0, 'an answer that asks has a question')
  return { seq: said.answer_seq, chat: chat(), at_ms: said.created_at_ms, asks, event: null, said }
}

function follows(event: BoardEvent, question: OpenQuestion): boolean {
  if (event === question.event) return false
  if (event.prior_answers !== undefined) return event.prior_answers >= question.seq
  return event.created_at_ms > question.at_ms
}

export function questions_open(
  events: readonly BoardEvent[],
  messages: readonly AgentMessage[],
  joined: Joined,
): readonly OpenQuestion[] {
  const read = chats_heard([...events, ...messages], joined)
  const here = joined.map(read)
  const chat = (who: Who | undefined, text?: string) => chat_of(here, who && read(who), text)
  const asked = [
    ...events.map((event) => event_question(event, () => chat(event.claim, event.text))),
    ...messages.map((said) => said_question(said, () => chat(said.author))),
  ]
  const newest = new Map<string | null, OpenQuestion>()

  for (const question of asked) {
    if (question === null) continue
    const was = newest.get(question.chat)
    if (was === undefined || question.seq > was.seq) newest.set(question.chat, question)
  }

  const replies = newest.size === 0
    ? []
    : events.filter(person_said).map((event) => ({ event, chat: chat(event.claim, event.text) }))
  const open = [...newest.values()].filter(
    (question) =>
      !replies.some(
        (one) =>
          (one.chat === null || question.chat === null || one.chat === question.chat) &&
          follows(one.event, question),
      ),
  )
  assert(open.length <= newest.size, 'a chat holds one open question')
  assert(open.every((one) => (one.event === null) !== (one.said === null)), 'it was asked once')
  return open
}

export function questions_held(
  events: readonly BoardEvent[],
  messages: readonly AgentMessage[],
): ReadonlySet<BoardEvent | AgentMessage> {
  const heard = new Map<string, Who>()
  for (const who of [...events.map((e) => e.claim), ...messages.map((m) => m.author)]) {
    if (who !== undefined) heard.set(who.label, who)
  }
  const open = questions_open(events, messages, [...heard.values()])
  return new Set(open.map((one) => (one.event ?? one.said)!))
}
