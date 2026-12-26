// The live words and numbers of a visual: `${/gb * 0.02}` inside a string, and
// {"$calc": "/gb * 0.02"} where a number goes. A sum reads places in the visual's state and does
// arithmetic, and nothing else: there is no name it can call but the few here, and no text is
// ever run as code. What does not read as a sum stays as it was written.

import { assert } from '../shared/assert'

type State = Readonly<Record<string, unknown>>
type Value = number | string | boolean | readonly unknown[] | null

const sum_length_max = 200
const depth_max = 16
export const place_pattern = /^(?:\/[A-Za-z0-9_-]{1,64}){1,4}$/
const place_refused = /\/(?:__proto__|prototype|constructor)(?:\/|$)/
export const place_safe = (path: unknown): path is string =>
  typeof path === 'string' && place_pattern.test(path) && !place_refused.test(path)

export function place_read(state: State, path: string): unknown {
  assert(place_safe(path), 'only a plain place is read')
  let at: unknown = state
  for (const key of path.slice(1).split('/')) {
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return undefined
    at = (at as Record<string, unknown>)[key]
  }
  return at
}

// The state with one place set. What stood in its way, if it holds nothing, is made room of.
export function place_put(
  state: State, path: string, value: unknown,
): Record<string, unknown> {
  assert(place_safe(path), 'only a plain place is set')
  const [key, ...rest] = path.slice(1).split('/') as [string, ...string[]]
  if (rest.length === 0) return { ...state, [key]: value }
  const held = Object.hasOwn(state, key) ? state[key] : null
  const under = held !== null && typeof held === 'object' && !Array.isArray(held) ? held : {}
  return { ...state, [key]: place_put(under as State, `/${rest.join('/')}`, value) }
}

const calls: Readonly<Record<string, (...given: number[]) => number>> = {
  round: (value, digits = 0) => {
    const by = 10 ** Math.min(6, Math.max(0, Math.trunc(digits)))
    return Math.round(value * by) / by
  },
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  min: Math.min,
  max: Math.max,
}

class NoSum extends Error {}

// A sum, read once from left to right: + and -, then * / %, then a sign, a number, a place, a
// call or brackets. A "/" where a value belongs opens a place; anywhere else it divides.
class Sum {
  private at = 0
  private depth = 0
  readonly places: string[] = []
  constructor(private readonly text: string, private readonly state: State) {}

  whole(): number {
    const value = this.added()
    this.space()
    if (this.at !== this.text.length) throw new NoSum()
    return value
  }

  private space() {
    while (this.text[this.at] === ' ') this.at += 1
  }

  private take(...marks: string[]): string | null {
    this.space()
    const mark = this.text[this.at]
    if (mark === undefined || !marks.includes(mark)) return null
    this.at += 1
    return mark
  }

  private match(pattern: RegExp): string | null {
    this.space()
    pattern.lastIndex = this.at
    const found = pattern.exec(this.text)?.[0] ?? null
    if (found !== null) this.at += found.length
    return found
  }

  private added(): number {
    let value = this.timed()
    for (let mark = this.take('+', '-'); mark; mark = this.take('+', '-')) {
      const next = this.timed()
      value = mark === '+' ? value + next : value - next
    }
    return value
  }

  private timed(): number {
    let value = this.one()
    for (let mark = this.take('*', '/', '%'); mark; mark = this.take('*', '/', '%')) {
      const next = this.one()
      value = mark === '*' ? value * next : mark === '/' ? value / next : value % next
    }
    return value
  }

  private one(): number {
    this.depth += 1
    if (this.depth > depth_max) throw new NoSum()
    const value = this.value()
    this.depth -= 1
    return value
  }

  private value(): number {
    if (this.take('-')) return -this.one()
    if (this.take('(')) {
      const value = this.added()
      if (!this.take(')')) throw new NoSum()
      return value
    }
    const digits = this.match(/\d+(?:\.\d+)?/y)
    if (digits !== null) return Number(digits)
    const place = this.match(/(?:\/[A-Za-z_][A-Za-z0-9_]{0,63}){1,4}/y)
    if (place !== null) return this.placed(place)
    return this.called()
  }

  private placed(place: string): number {
    if (!place_safe(place)) throw new NoSum()
    this.places.push(place)
    const value = place_read(this.state, place)
    if (value === true) return 1
    if (value === undefined || value === null || value === '' || value === false) return 0
    if (Array.isArray(value)) return value.length
    const number = Number(value)
    if (!Number.isFinite(number)) throw new NoSum()
    return number
  }

  private called(): number {
    const name = this.match(/[a-z]+/y)
    if (name === null || !Object.hasOwn(calls, name) || !this.take('(')) throw new NoSum()
    const given = [this.added()]
    while (this.take(',')) given.push(this.added())
    if (!this.take(')') || given.length > 8) throw new NoSum()
    return calls[name]!(...given)
  }
}

type Told = { readonly value: Value; readonly places: readonly string[] }

function told(text: string, state: State): Told | null {
  const plain = text.trim()
  if (plain.length > sum_length_max) return null
  if (place_safe(plain)) {
    return { value: (place_read(state, plain) as Value | undefined) ?? null, places: [plain] }
  }
  const sum = new Sum(plain, state)
  try {
    const value = sum.whole()
    return { value: Number.isFinite(value) ? value : null, places: sum.places }
  } catch (error) {
    if (error instanceof NoSum) return null
    throw error
  }
}

function said(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') {
    return value.toLocaleString('en-US', { maximumFractionDigits: 2 })
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (Array.isArray(value)) return value.map(said).join(', ')
  return typeof value === 'string' ? value : ''
}

const live_pattern = /\$\{([^{}]{1,200})\}/gu

export type Filled = { readonly text: string; readonly blank: readonly string[] }

// A string with its live words in place, and the places it read that hold nothing yet.
export function text_filled(text: string, state: State): Filled {
  const blank: string[] = []
  const filled = text.replace(live_pattern, (written, inner: string) => {
    const one = told(inner, state)
    if (one === null) return written
    for (const place of one.places) {
      const held = place_read(state, place)
      const none = held === undefined || held === null
      if (none || (typeof held === 'string' && held.trim() === '')) blank.push(place)
      else if (Array.isArray(held) && held.length === 0) blank.push(place)
    }
    return said(one.value)
  })
  return { text: filled, blank }
}

// A part's props with every live word and sum in place, but for those named in `kept`.
export function props_filled(value: unknown, state: State, kept: readonly string[] = []): unknown {
  if (typeof value === 'string')
    return value.includes('${') ? text_filled(value, state).text : value
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((one) => props_filled(one, state))
  const entries = Object.entries(value)
  if (entries.length === 1 && entries[0]![0] === '$calc') {
    const sum = entries[0]![1]
    return typeof sum === 'string' ? (told(sum, state)?.value ?? null) : null
  }
  return Object.fromEntries(
    entries.map(([key, one]) => [key, kept.includes(key) ? one : props_filled(one, state)]),
  )
}
