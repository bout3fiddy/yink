// Two ends that tell each other, each in a turn of its own. An end may be handed to another program
// of the browser, which hears it from then on.

import type { Program } from '../outside/program'

type Hears = ((event: MessageEvent) => void) | null

export class Port extends EventTarget {
  private other: Port | null = null
  private hears: Hears = null
  private closed = false
  // What came before anybody listened.
  private waiting: unknown[] | null = []

  private constructor(private owner: Program, private readonly on_close: () => void) {
    super()
  }

  // Both ends of a new pair. `ends` is told once either is closed.
  static pair(owner: Program, ends: () => void): [Port, Port] {
    const [one, two] = [new Port(owner, ends), new Port(owner, ends)]
    one.other = two
    two.other = one
    return [one, two]
  }

  get onmessage(): Hears {
    return this.hears
  }

  set onmessage(hears: Hears) {
    this.hears = hears
    this.start()
  }

  handed_to(owner: Program): void {
    this.owner = owner
  }

  start(): void {
    const { waiting } = this
    this.waiting = null
    for (const data of waiting ?? []) this.comes(data)
  }

  postMessage(data: unknown): void {
    if (!this.owner.gone) this.other?.comes(structuredClone(data))
  }

  private comes(data: unknown): void {
    const { owner } = this
    if (this.waiting !== null) return void this.waiting.push(data)
    if (owner.gone) return
    owner.computer.clock.after(0, owner, () => {
      if (this.closed) return
      const event = new MessageEvent('message', { data })
      this.hears?.(event)
      this.dispatchEvent(event)
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.other !== null) this.other.other = null
    this.other = null
    this.on_close()
  }
}

// `made` is told of each pair, and gives what is run once it is closed.
export function channel_class(program: Program, made = () => () => {}) {
  return class MessageChannel {
    readonly port1: Port
    readonly port2: Port
    constructor() {
      [this.port1, this.port2] = Port.pair(program, made())
    }
  }
}
