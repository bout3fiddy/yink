import { assert } from '../../shared/assert'
import type { Prng } from '../prng'
import type { Person } from './person'

export type Mark = {
  readonly word: string
  readonly kind: string
  readonly author: Person
  board: string | null
  readonly at_ms: number
  tried: string | null
  refused?: string
  nowhere?: string
  readonly readers: Set<Person>
  shown_on?: string
  shared?: boolean
  told_on?: Set<string>
  said_on?: Set<string>
  long?: Long
}

export type Long = {
  readonly text: string
  readonly words: readonly [string, string, string]
  given: boolean
}

const pattern = /zq[0-9a-z]{8}/g
const letters = '0123456789abcdefghijklmnopqrstuvwxyz'

export class Marks {
  private readonly all = new Map<string, Mark>()

  constructor(private readonly prng: Prng) {}

  make(
    kind: string,
    author: Person,
    board: string | null,
    at_ms: number,
    tried: string | null = null,
  ): Mark {
    const word = this.word()
    const mark = { word, kind, author, board, at_ms, tried, readers: new Set([author]) }
    this.all.set(word, mark)
    return mark
  }

  private word(): string {
    let word = 'zq'
    for (let count = 0; count < 8; count += 1) word += letters[this.prng.below(36)]
    assert(!this.all.has(word), 'a mark is made once')
    return word
  }

  long(mark: Mark, length: number): string {
    const words = [mark.word, this.word(), this.word()] as const
    for (const word of words) this.all.set(word, mark)
    let count = 0
    const until = (text: string, end: number): string => {
      let next = text
      while (next.length < end) next += ` and ${count += 1}`
      return next
    }
    const half = until(words[0], (length - words[1].length) / 2 - 8)
    const text = `${until(`${half} ${words[1]}`, length - words[2].length - 10)} ${words[2]}`
    mark.long = { text, words, given: false }
    return text
  }

  renamed(text: string, was: Mark, is: Mark): string {
    const others = new Map([[was.word, is.word]])
    const next = (one: string) => one.replace(pattern, (word) => {
      if (this.all.get(word) !== was) return word
      const other = others.get(word) ?? this.word()
      others.set(word, other)
      this.all.set(other, is)
      return other
    })
    const { long } = was
    if (long !== undefined) {
      const words = long.words.map(next) as unknown as Long['words']
      is.long = { text: next(long.text), words, given: false }
    }
    return next(text)
  }

  get(word: string): Mark | undefined {
    return this.all.get(word)
  }

  of(board: string): Mark[] {
    return [...this.all.values()].filter((mark) => mark.board === board)
  }

  in(text: string): Mark[] {
    const found = new Set<Mark>()
    for (const [word] of text.matchAll(pattern)) {
      const mark = this.all.get(word)
      if (mark !== undefined) found.add(mark)
    }
    return [...found]
  }
}
