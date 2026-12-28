// What a board has answered lately, and what its agents wait on the person to answer, sent with
// the list of boards so the list can mark the ones that hold something new. Which answers are
// unread is the reading device's own knowledge and stays there: the board sends only each late
// answer's place among its answers and the chat it is in, and of each question waiting, how many
// answers came before it and its chat, never their words.

import { assert } from './assert'
import { addressed_to } from './addressed'
import { chats_by_id, member_chat, type BoardMember, type ChatsRead } from './board_member'
import { event_kind_retired, event_state_terminal, type EventState } from './whiteboard'

// No reader needs more than the last ten answers: past ten the list says a number.
export const news_answers_max = 10

// Nor more than ten questions waiting on them, the oldest.
export const news_questions_max = 10

export type NewsAnswer = readonly [seq: number, chat: string | null]

// A question an agent waits on the person to answer: how many of the board's answers came
// before it, and its chat.
export type NewsQuestion = readonly [after: number, chat: string | null, kind: 'asks']

// Newest first, a question among the answers where it came.
export type BoardNews = readonly (NewsAnswer | NewsQuestion)[]

export const news_asks = (line: NewsAnswer | NewsQuestion): line is NewsQuestion =>
  line.length === 3

// The board's agents now, as their chats know them: each by its id and name, with the chat it
// carries on when it carries on one another agent began.
export type Who = BoardMember
export type Joined = readonly Who[]

// Which chat a line is in, by the id of the agent that began it, a name that never changes. A
// line is in the chat of the agent that took it or wrote it, even after that agent has left,
// else in the chat of the agent here it names. `taken_by` is undefined for a request nobody has
// taken; one of those that names no agent here is in no chat.
export function chat_of(
  joined: Joined,
  taken_by: Who | undefined,
  text: string | null | undefined,
): string | null {
  assert(Array.isArray(joined), 'the agents of a board are listed')
  const labels = joined.map((who) => who.label)
  assert(new Set(labels).size === labels.length, 'each agent here is named once')
  const named =
    taken_by === undefined
      ? joined.find((who) => who.label === addressed_to(text ?? undefined, labels))
      : taken_by

  return named === undefined ? null : member_chat(named)
}

// Which chat a line is in, named as it is read: by the agent in that chat now, else by the id of
// the agent that began it.
export function lane_of(
  joined: Joined,
  taken_by: Who | undefined,
  text: string | null | undefined,
): string | null {
  const chat = chat_of(joined, taken_by, text)
  return chat === null ? null : lane_named(joined, chat)
}

// A chat, by the id of the agent that began it, as it is read: by its agent here, else by that id.
export function lane_named(joined: Joined, chat: string): string {
  assert(chat.length > 0, 'a chat is named')
  const here = joined.find((who) => member_chat(who) === chat)
  assert(here === undefined || member_chat(here) === chat, 'a chat is read by its agent here')
  return here?.label ?? chat
}

// The chat a lane reads, by the id of the agent that began it: the chat of the agent here by
// that name, else the lane itself, which is then that id. The inverse of lane_named.
export function lane_chat(joined: Joined, lane: string): string {
  assert(lane.length > 0, 'a lane is named')
  const here = joined.find((who) => who.label === lane)
  return here === undefined ? lane : member_chat(here)
}

// The members of a board's lines and its agents here, each read with its chat named by id.
export function chats_heard(
  lines: readonly { readonly claim?: Who; readonly author?: Who }[],
  joined: Joined,
): ChatsRead {
  const heard = lines.flatMap(({ claim, author }) => [claim, author].filter((one) => !!one))
  assert(heard.length <= 2 * lines.length, 'a line has at most its taker and its writer')
  return chats_by_id([...heard, ...joined])
}

export type AnswerAsked = {
  readonly kind: string
  readonly state: EventState
  readonly message?: string
  readonly answer_seq?: number
  readonly claim?: Who
  readonly text?: string

  // Ticked checked by the person, on any device: read on every one, so never news.
  readonly checked_at_ms?: number

  // What the agent asks the person while it holds the request; `chosen` once they answered.
  readonly question?: { readonly chosen?: number; readonly after?: number }
}
export type AnswerSaid = { readonly answer_seq: number; readonly author?: Who }

// One of a board's latest answers: its place among the answers, its chat by id, and the request
// it ended or the words an agent said unasked, whichever it was.
export type Answered<E, M> = {
  readonly seq: number
  readonly chat: string | null
  readonly request: E | null
  readonly said: M | null
}

// The latest answers of one board, newest first: those that ended a request with words, and
// those an agent said unasked, each with its chat by id, as a device keeps what it has read.
// They are the same answers the board's chat counts as unread. Whatever reads a board's latest
// answers reads them here, so the list's marks and the words beside them never disagree.
export function answers_latest<E extends AnswerAsked, M extends AnswerSaid>(
  events: readonly E[],
  messages: readonly M[],
  joined: Joined,
  include_checked = false,
): readonly Answered<E, M>[] {
  const answers: Answered<E, M>[] = []
  const read = chats_heard([...events, ...messages], joined)
  const here = joined.map(read)
  assert(here.length === joined.length, 'every agent here is read')

  for (const event of events) {
    const ended = event_state_terminal(event.state) && event.message !== undefined
    const seq = event.answer_seq

    if (
      seq !== undefined &&
      ended &&
      !event_kind_retired(event.kind) &&
      (include_checked || event.checked_at_ms === undefined)
    ) {
      const chat = chat_of(here, event.claim && read(event.claim), event.text)
      answers.push({ seq, chat, request: event, said: null })
    }
  }

  for (const message of messages) {
    assert(Number.isSafeInteger(message.answer_seq), 'what an agent says is counted')
    const chat = chat_of(here, message.author && read(message.author), null)
    answers.push({ seq: message.answer_seq, chat, request: null, said: message })
  }

  const latest = answers.sort((a, b) => b.seq - a.seq).slice(0, news_answers_max)
  assert(latest.length <= news_answers_max, 'only the latest answers are read')
  assert(latest.every(({ seq }) => seq > 0), 'an answer has a place among the answers')
  return latest
}

// Those answers as the list of boards sends them: each one's place and chat, never its words.
// An answer the person ticked checked is read, wherever they ticked it. Among them, newest
// first as they came, the questions agents wait on the person to answer.
export function board_news(
  events: readonly AnswerAsked[],
  messages: readonly AnswerSaid[],
  joined: Joined,
): BoardNews {
  const latest = answers_latest(events, messages, joined)
  const answers = latest.map(({ seq, chat }): NewsAnswer => [seq, chat])
  const questions = questions_waiting(events, joined, latest[0]?.seq ?? 0).reverse()

  // A question stands after the answers that came before it, and before the next.
  const place = (line: NewsAnswer | NewsQuestion) => (news_asks(line) ? line[0] + 0.5 : line[0])
  const news = [...answers, ...questions].sort((a, b) => place(b) - place(a))
  assert(answers.length <= news_answers_max, 'only the latest answers are sent')
  assert(questions.length <= news_questions_max, 'only the oldest questions are sent')
  assert(news.every(line_valid), 'news made here is news a page accepts')
  return news
}

// The questions on the person's open requests that they have not answered, the oldest first.
// One asked before the board counted the answers it came after stands after them all.
function questions_waiting(
  events: readonly AnswerAsked[],
  joined: Joined,
  newest: number,
): NewsQuestion[] {
  assert(Number.isSafeInteger(newest) && newest >= 0, 'answers are counted')
  const read = chats_heard(events, joined)
  const here = joined.map(read)
  const waiting = events.filter(
    ({ state, question }) =>
      !event_state_terminal(state) && question !== undefined && question.chosen === undefined,
  )
  const questions = waiting.slice(0, news_questions_max).map((event): NewsQuestion => {
    const chat = chat_of(here, event.claim && read(event.claim), event.text)
    return [event.question?.after ?? newest, chat, 'asks']
  })
  assert(questions.length <= waiting.length, 'each question is a request')
  return questions
}

const chat_valid = (value: unknown) =>
  value === null || (typeof value === 'string' && value.length > 0)

const answer_valid = (value: unknown): value is NewsAnswer =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isSafeInteger(value[0]) &&
  value[0] > 0 &&
  chat_valid(value[1])

const question_valid = (value: unknown): value is NewsQuestion =>
  Array.isArray(value) &&
  value.length === 3 &&
  Number.isSafeInteger(value[0]) &&
  value[0] >= 0 &&
  chat_valid(value[1]) &&
  value[2] === 'asks'

const line_valid = (value: unknown) => answer_valid(value) || question_valid(value)

// Read by the page from the network: every board's news is checked before it is counted.
export function news_valid(value: unknown): value is Readonly<Record<string, BoardNews>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  return Object.values(value).every(
    (news) =>
      Array.isArray(news) &&
      news.every(line_valid) &&
      news.filter(answer_valid).length <= news_answers_max &&
      news.filter(question_valid).length <= news_questions_max,
  )
}
