// The pictures a board's hosts are waiting for (`shared/board_render.ts`). A request goes to
// every open stage, and the first answer settles it; a later one finds nothing waiting. A
// request no stage answers in time is settled as slow, so a host never waits without bound.

import { assert } from '../shared/assert'
import {
  render_id_pattern,
  render_requests_count_max,
  render_wait_ms_max,
  type RenderAnswer,
  type RenderRequest,
} from '../shared/board_render'
import type { Grant } from './grant'
import type { Time } from '../shared/time'

export type RenderResult =
  | { readonly kind: 'answer'; readonly answer: RenderAnswer }
  | { readonly kind: 'stage_absent' | 'stage_slow' | 'busy' }

export class BoardRenders {
  private readonly waiting = new Map<string, (result: RenderResult) => void>()

  constructor(private readonly time: Time) {}

  // Sends the request to the stages `send` reaches, and resolves with the first answer.
  // `send` returns how many stages it reached.
  ask(
    request: RenderRequest, send: (request: RenderRequest) => number, grant?: Grant,
  ): Promise<RenderResult> {
    assert(render_id_pattern.test(request.id), 'a request is named')
    assert(!this.waiting.has(request.id), 'a request is asked once')

    if (this.waiting.size === render_requests_count_max) return Promise.resolve({ kind: 'busy' })

    // Register before sending. Even a synchronous reply or a board closed
    // during dispatch must find its waiter and settle exactly once.
    return new Promise((resolve, reject) => {
      let release: (() => void) | null | undefined
      const timer = this.time.timeout_set(
        () => this.settle(request.id, { kind: 'stage_slow' }), render_wait_ms_max,
      )
      this.waiting.set(request.id, (result) => {
        release?.(); this.time.timeout_clear(timer); resolve(result)
      })
      release = grant?.own(() => this.settle(request.id, { kind: 'busy' }))
      if (release === null) return
      assert(this.waiting.size <= render_requests_count_max, 'waiting requests are bounded')
      try {
        if (send(request) === 0) this.settle(request.id, { kind: 'stage_absent' })
      } catch (error) {
        release?.()
        if (this.waiting.delete(request.id)) this.time.timeout_clear(timer)
        reject(error)
      }
    })
  }

  answer(id: string, answer: RenderAnswer): boolean {
    assert(typeof id === 'string', 'an answer names its request')
    const accepted = this.settle(id, { kind: 'answer', answer })
    assert(!this.waiting.has(id), 'an answered request waits no more')
    return accepted
  }

  private settle(id: string, result: RenderResult): boolean {
    assert(render_id_pattern.test(id) || !this.waiting.has(id), 'a waiter has a valid id')
    const done = this.waiting.get(id)
    if (!done) return false
    this.waiting.delete(id)
    done(result)
    assert(!this.waiting.has(id), 'a receipt settles only once')
    return true
  }

  idle(): boolean {
    assert(this.waiting.size <= render_requests_count_max, 'waiting requests are bounded')
    assert(this.waiting.size >= 0, 'a count is never negative')
    return this.waiting.size === 0
  }

  // The board is closing: nothing it was asked will be answered.
  close(): void {
    for (const id of this.waiting.keys()) {
      const released = this.settle(id, { kind: 'busy' })
      assert(released, 'each pending render is released on close')
    }
    assert(this.waiting.size === 0, 'no request is left waiting')
  }
}
