import { expect, test } from 'bun:test'
import { news_tally } from '../client/chat_lanes'
import { board_news, news_answers_max } from './board_news'

const answered = (seq: number) => ({
  kind: 'sketch_notify',
  state: 'updated' as const,
  message: `Answer ${seq}`,
  answer_seq: seq,
  text: `Do ${seq}`,
})

test('a checked answer does not hide older unread answers from news', () => {
  const total = news_answers_max + 2
  const events = Array.from({ length: total }, (_, index) => answered(index + 1))
  const ticked = (seq: number) =>
    events.map((event) => (event.answer_seq === seq ? { ...event, checked_at_ms: 1 } : event))
  const latest = board_news(ticked(total), [], [])
  expect(latest.map(([seq]) => seq)).toEqual(
    Array.from({ length: news_answers_max }, (_, index) => total - 1 - index),
  )
  expect(news_tally(latest, { all: 0, lanes: {} }).more).toBe(true)
  expect(board_news(ticked(1), [], []).map(([seq]) => seq)).toEqual(
    Array.from({ length: news_answers_max }, (_, index) => total - index),
  )
})
