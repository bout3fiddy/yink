// How what one program writes reaches the one that reads it. The system promises the order of the
// bytes and nothing more: a part may come alone, cut at any byte and within a letter too, and what
// was written in two turns may come in one.

import { Prng } from '../prng'
import type { Clock, Owner } from './clock'

export class Pieces {
  // How much of it is cut, and how much waits for more: none, where all comes as it was written.
  share = 0
  private prng = new Prng(1)

  begins(prng: Prng, share: number): void {
    this.prng = prng
    this.share = share
  }

  // How many of so many bytes come now.
  size(length: number): number {
    if (length < 2 || !this.prng.chance(this.share)) return length
    return 1 + this.prng.below(length - 1)
  }

  wait_ms(): number {
    return this.prng.chance(this.share / 2) ? this.prng.below(4) : 0
  }
}

// One way from a program to another. `null` is the end of it.
export class Carried {
  private held: Uint8Array[] = []
  private ends = false
  private on_way = false
  // All of it has come, and its end.
  over = false

  constructor(
    private readonly clock: Clock, private readonly reader: Owner,
    private readonly pieces: Pieces, private readonly push: (bytes: Uint8Array | null) => void,
    private readonly takes_ms = 0,
  ) {}

  write(bytes: Uint8Array | null): void {
    if (this.ends) return
    if (bytes === null) this.ends = true
    else this.held.push(bytes)
    if (this.on_way) return
    this.on_way = true
    this.clock.after(this.takes_ms + this.pieces.wait_ms(), this.reader, () => this.arrives())
  }

  // Brings what is there now.
  arrives(): void {
    this.on_way = false
    if (this.held.length > 0) {
      const all = Buffer.concat(this.held)
      const size = this.pieces.size(all.length)
      this.held = size < all.length ? [all.subarray(size)] : []
      this.push(all.subarray(0, size))
    }
    if (this.held.length === 0 && !this.ends || this.over) return
    if (this.held.length === 0) {
      this.over = true
      return this.push(null)
    }
    if (this.on_way) return
    this.on_way = true
    this.clock.after(this.takes_ms + this.pieces.wait_ms(), this.reader, () => this.arrives())
  }
}
