// A dashboard open on a device: it follows a file of numbers, and asks its questions again when it
// is told of a change, as `src/client/feed_stream.ts` and `data_feed.tsx` do it.

import {
  feed_batch_max, feed_query_url, feed_stream_url, type FeedPingEvent, type FeedQueryResult,
} from '../../../shared/data_feed'
import type { Program } from '../../outside/program'
import type { Answer, Browser } from '../../world/browser'
import type { World } from '../../world/world'
import type { Question } from './feed_sql'

// A page asks again so long after a stream ended, and gives one up that is silent for so long.
const again_ms = 4000
const silent_ms_max = 20_000

export type Told = Readonly<Record<string, FeedQueryResult>>

export class Dashboard {
  // What each question was last answered with.
  readonly shown = new Map<Question, FeedQueryResult>()
  private readonly program: Program
  private readonly over = new AbortController()
  // Whether the last it asked had no answer.
  unanswered = false
  private asked = 0
  private answered = 0

  constructor(
    private readonly world: World,
    readonly browser: Browser,
    readonly feed: string,
    readonly questions: readonly Question[],
    // Told of every answer.
    private readonly on_answer: (asked_ms: number, sent: readonly Question[], got: Answer) => void,
  ) {
    this.program = browser.program
    void this.follows()
  }

  get open(): boolean {
    return !this.over.signal.aborted && !this.program.gone && this.browser.program === this.program
  }

  close(): void {
    this.over.abort()
  }

  private wait(ms: number): Promise<void> {
    return new Promise((done) => void this.world.clock.after(ms, this.program, done))
  }

  private async follows(): Promise<void> {
    while (this.open) {
      await this.stream_read().catch(() => {})
      await this.wait(again_ms)
    }
  }

  private async stream_read(): Promise<void> {
    const { signal } = this.over
    const { body, ok } = await this.browser.stream(feed_stream_url(this.feed), { signal })
    if (!ok || body === null) return
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    for (;;) {
      const part = await this.part_read(reader)
      if (part === null || !this.open) return void reader.cancel().catch(() => {})
      const events = (text + decoder.decode(part, { stream: true })).split('\n\n')
      text = events.pop()!
      if (events.some((event) => ping_of(event)?.feed === this.feed)) void this.asks()
    }
  }

  // Null at the end of the stream, and when nothing came for too long.
  private async part_read(
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<Uint8Array | null> {
    const { clock } = this.world
    return new Promise((done, failed) => {
      const silent = clock.after(silent_ms_max, this.program, () => done(null))
      reader.read().then(({ value }) => {
        clock.cancel(silent)
        done(value ?? null)
      }, failed)
    })
  }

  private async asks(): Promise<void> {
    const at = ++this.asked
    for (let from = 0; from < this.questions.length; from += feed_batch_max) {
      const some = this.questions.slice(from, from + feed_batch_max)
      const got = await questions_ask(this.world, this.browser, this.feed, some, this.on_answer)
      // One asked later may have been answered first.
      if (got === null) this.unanswered = true
      if (got === null || at < this.answered) return
      some.forEach((one, place) => this.shown.set(one, got[`q${place}`]!))
    }
    this.answered = at
    this.unanswered = false
  }
}

function ping_of(event: string): FeedPingEvent | null {
  const line = event.split('\n').find((one) => one.startsWith('data: '))
  return line === undefined ? null : JSON.parse(line.slice('data: '.length)) as FeedPingEvent
}

export async function questions_ask(
  world: World, browser: Browser, feed: string, some: readonly Question[],
  told: (asked_ms: number, sent: readonly Question[], got: Answer) => void,
): Promise<Told | null> {
  const asked_ms = world.clock.elapsed_ms()
  const queries = some.map((one, place) => ({ id: `q${place}`, ...one }))
  const got = await browser.ask(feed_query_url(feed), { json: { queries } })
  told(asked_ms, some, got)
  return got.ok ? got.json?.results as Told : null
}
