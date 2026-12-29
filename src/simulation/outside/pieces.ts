import { Prng } from '../prng'
import type { Clock, Owner } from './clock'

export class Pieces {
  share = 0
  private prng = new Prng(1)

  begins(prng: Prng, share: number): void {
    this.prng = prng
    this.share = share
  }

  size(length: number): number {
    if (length < 2 || !this.prng.chance(this.share)) return length
    return 1 + this.prng.below(length - 1)
  }

  wait_ms(): number {
    return this.prng.chance(this.share / 2) ? this.prng.below(4) : 0
  }
}

export class Carried {
  private held: Uint8Array[] = []
  private ends = false
  private on_way = false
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
