// What came of a run, in a few short texts: a run with the same ones went the same way. Where Yink
// was broken on purpose and nothing noticed, they say whether that did anything at all, and where.

import { screens_of } from '../screen/screens'
import type { World } from './world'

export type Trace = {
  // Everything that was asked, answered and said over the network.
  readonly told: string
  // What each page showed as each step began.
  readonly shown: string
  // The files on the computer at the end.
  readonly kept: string
}
export const trace_parts = ['told', 'shown', 'kept'] as const satisfies (keyof Trace)[]

class Sum {
  private sum = 0n

  add(value: string | Uint8Array): void {
    this.sum = Bun.hash.wyhash(value, this.sum)
  }

  toString(): string {
    return this.sum.toString(36)
  }
}

// To be called before anything runs. What it gives is asked for after the end.
export function traced(world: World): () => Trace {
  const [told, shown] = [new Sum(), new Sum()]
  const { network } = world
  const { on_request, on_sent, on_told } = network
  network.on_request = (from, request, about) => {
    told.add(`${request.method} ${request.url}`)
    on_request?.(from, request, about)
  }
  network.on_sent = (to, about, bytes) => {
    told.add(bytes)
    on_sent?.(to, about, bytes)
  }
  network.on_told = (from, to, bytes, url) => {
    told.add(bytes)
    on_told?.(from, to, bytes, url)
  }
  world.on_step = () => {
    for (const { program, window } of screens_of(world).pages) {
      if (!program.gone) shown.add((window.document as unknown as Document).body.innerHTML)
    }
  }
  return () => {
    const kept = new Sum()
    for (const { file, node } of world.mac.files.all()) {
      kept.add(file)
      if (node.kind === 'file') kept.add(node.bytes())
    }
    return { told: `${told}`, shown: `${shown}`, kept: `${kept}` }
  }
}
