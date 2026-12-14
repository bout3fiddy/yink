import { assert } from '../shared/assert'

type Route = Response | Promise<Response> | undefined

// Bun can retain a transport reference after a revoked WebSocket's close callback. Drain the
// operations that can actually write to disk, not the lifetime of that transport reference.
export const requests_max = 2048
// The questions pages leave waiting on their held connections (http_held.ts) have room of their
// own: however many wait, a page, an agent's call or a drawing's connection is never refused
// for them. A device keeps four connections of sixteen questions, the Mac thirty-two.
export const held_waiting_max = 1024

export class HttpWork {
  private pending = 0
  private held = 0
  private settle: (() => void) | null = null
  private stopping = false

  get closed() { return this.stopping }

  run(handle: () => Route): Route {
    assert(this.pending <= requests_max, 'requests at work are bounded')
    return this.counted(handle, false)
  }

  // A question a page's held connection carries, in its own room.
  held_run(handle: () => Route): Route {
    assert(this.held <= held_waiting_max, 'held questions at work are bounded')
    return this.counted(handle, true)
  }

  private counted(handle: () => Route, held: boolean): Route {
    const full = held ? this.held >= held_waiting_max : this.pending >= requests_max
    if (this.closed || full) return new Response(null, { status: 503 })

    const result = handle()

    if (!(result instanceof Promise)) return result

    if (held) this.held++
    else this.pending++
    assert(this.pending <= requests_max && this.held <= held_waiting_max, 'one slot each')
    return result.finally(() => {
      assert((held ? this.held : this.pending) > 0, 'a completed operation held a slot')
      if (held) this.held--
      else this.pending--

      if (this.pending + this.held === 0) this.settle?.()
    })
  }

  close() {
    assert(!this.closed, 'one shutdown owns the drain')
    this.stopping = true
    assert(this.settle === null, 'no other waiter')
    return this.pending + this.held === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          this.settle = resolve
        })
  }
}
