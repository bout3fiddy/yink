// The single source of chance in a simulation. Everything random derives from one seed.

import { assert } from '../shared/assert'

// Mulberry32. Only the bits matter during mixing.
const increment = 0x6d2b79f5
function mix(state: number): number {
  let mixed = Math.imul(state ^ (state >>> 15), state | 1)
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
  return mixed ^ (mixed >>> 14)
}

export class Prng {
  private state: number

  constructor(seed: number) {
    assert(Number.isInteger(seed), 'seed is an integer')
    assert(seed >= 0, 'seed is not negative')
    // Mixed so that neighbouring seeds do not produce neighbouring streams.
    this.state = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ 0xc2b2ae35) >>> 0
  }

  fraction(): number {
    this.state = (this.state + increment) >>> 0
    return (mix(this.state) >>> 0) / 0x1_0000_0000
  }

  // below(256) takes the high byte of one word. Take exactly the same
  // sequence without converting every byte of a simulated upload to a fraction.
  fill_bytes(bytes: Uint8Array): void {
    // Keep a signed 32-bit accumulator local through the loop. The following
    // draw must see the same unsigned state even after wrapping many times.
    let state = this.state | 0
    for (let i = 0; i < bytes.length; i++) {
      state = (state + increment) | 0
      bytes[i] = mix(state) >>> 24
    }
    this.state = state >>> 0
  }

  // An integer in [0, bound).
  below(bound: number): number {
    assert(Number.isInteger(bound), 'bound is an integer')
    assert(bound > 0, 'bound is positive')
    return Math.floor(this.fraction() * bound)
  }

  // An integer in [low, high], both inclusive.
  between(low: number, high: number): number {
    assert(low <= high, 'range is not inverted')
    return low + this.below(high - low + 1)
  }

  chance(probability: number): boolean {
    assert(probability >= 0, 'probability is at least zero')
    assert(probability <= 1, 'probability is at most one')
    return this.fraction() < probability
  }
}
