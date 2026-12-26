// Every text anyone in a run writes carries a mark: a word found nowhere else. Wherever it turns
// up later, in an answer, on a screen or on the disk, the run knows who wrote it and where it
// belongs. That is how one rule about who may see and change what covers all of Yink.

import { assert } from '../../shared/assert'
import type { Prng } from '../prng'
import type { Person } from './person'

export type Mark = {
  readonly word: string
  // What it is part of: 'board name', 'shape', 'request', …
  readonly kind: string
  readonly author: Person
  // The board it belongs to, or null for what is the person's alone. A new board's is told later.
  board: string | null
  readonly at_ms: number
  // Set when somebody wrote it who may not: where they tried. It must never be kept, unless the
  // person whose computer it is says the same.
  tried: string | null
  // Set when every request it was in was refused: where. It must never be kept either.
  refused?: string
  // Set when nobody was to hear it: when it was said. No page may send it, and nobody keep it.
  nowhere?: string
  // Those it was given to besides the person whose computer it is: a guest's own words are theirs.
  readonly readers: Set<Person>
  // The board of the agent that gave it to a command, if one did: a board shows what its agents
  // run.
  shown_on?: string
  // Set when two things were given it on purpose, as their one name.
  shared?: boolean
  // The boards whose agents the person told it: they wrote to them while they looked at another.
  told_on?: Set<string>
  // Other boards on which somebody of the run says it on purpose, for all who are there.
  said_on?: Set<string>
  // Set for a long text: all of it, and what stands in it at its start, middle and end.
  long?: Long
}

export type Long = {
  readonly text: string
  readonly words: readonly [string, string, string]
  // Whether all of it was given to Yink. A step may have made it shorter before.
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

  // A text of about this length with the mark at its start and others in its middle and at its
  // end, by which it is known where it was cut. All three stand for the same mark. What is between
  // them is counted, so that no two places in it are alike.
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

  // The same text with another mark: each word by which the one before was known in it is another.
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

  // Every mark that belongs to a board.
  of(board: string): Mark[] {
    return [...this.all.values()].filter((mark) => mark.board === board)
  }

  // Every mark in a text, each once.
  in(text: string): Mark[] {
    const found = new Set<Mark>()
    for (const [word] of text.matchAll(pattern)) {
      const mark = this.all.get(word)
      if (mark !== undefined) found.add(mark)
    }
    return [...found]
  }
}
