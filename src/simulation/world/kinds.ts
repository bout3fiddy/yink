// What kind of value each place in the answers holds. One that holds numbers, or one of a few words
// of Yink's own such as a state, never holds anything else, whatever was sent to it. What the kind
// of a place is comes from what it held before in the run: nothing is known of any address.

import type { World } from './world'

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

// These hold an id, the name of something of others, or what somebody wrote, that may read like a
// word of Yink's own.
const named = new RegExp('(^| )(id|key|session|board|place|model|chosen|to_chat|recipe|' +
  'arranged #|muted_boards #|(listening|sleeping|agents|crew|named …)( #)?|who|' +
  '(\\w+_)?(name|title|label|text|message|question|note|draft|said|reply|output))$')
const is_id = /^(?!zq)(?=[^\s]*\d)[\w:.-]+$/
const own_word = /["'`]([a-z][a-z_-]{1,24})["'`]/g
const own_word_kind = 'one of its own words'

const own_words_kept = new WeakMap<object, ReadonlySet<string>>()

function own_words({ packs: { command } }: World): ReadonlySet<string> {
  const kept = own_words_kept.get(command) ??
    new Set([...command.text.matchAll(own_word)].map(([, word]) => word!))
  own_words_kept.set(command, kept)
  return kept
}

// What stands on a board is whatever people and agents put there.
const of_others = /^\/api\/(drawing\.json|whiteboard\/(native\/scene|take\/read))/
const depth_max = 8

export class Kinds {
  private readonly kinds = new Map<string, string>()
  private release = ''

  constructor(private readonly world: World) {}

  // What one address says, as the person is told.
  look(address: string, value: unknown): void {
    if (of_others.test(address)) return
    const release = this.world.release()
    // Each release may hold things its own way.
    if (release !== this.release) this.kinds.clear()
    this.release = release
    this.walk(address.replace(/\?.*/, ''), value, 0)
  }

  private kind(place: string, value: unknown): string | null {
    if (value === null || value === undefined || value === '') return null
    if (Array.isArray(value)) return 'a list'
    if (typeof value !== 'string') return typeof value === 'object' ? 'parts' : `a ${typeof value}`
    return !named.test(place) && own_words(this.world).has(value) ? own_word_kind : 'words'
  }

  private walk(place: string, value: unknown, depth: number): void {
    const kind = this.kind(place, value)
    if (kind !== null) this.held(place, kind, value)
    if (!inner(value) || depth >= depth_max) return
    if (!Array.isArray(value)) {
      for (const [name, one] of Object.entries(value)) {
        const plain = name.replace(/^default$|[0-9a-f-]{12,}|^\w+:.*/, '…')
        this.walk(`${place} ${plain}`, one, depth + 1)
      }
      return
    }
    // One whose parts are of several kinds is no list of things alike.
    const several = new Set(value.filter((one) => one !== null).map((one) => typeof one)).size > 1
    if (!several) for (const one of value) this.walk(`${place} #`, one, depth + 1)
  }

  private held(place: string, kind: string, value: unknown): void {
    const before = this.kinds.get(place)
    if (before === undefined || before === 'words' && kind === own_word_kind) {
      if (before === undefined) this.kinds.set(place, kind)
      return
    }
    if (before === kind) return
    this.kinds.set(place, kind)
    // The id of a thing, where one that reads like a word came first.
    if (kind === 'words' && before === own_word_kind && is_id.test(String(value))) return
    this.world.finding('a place holds one kind of value', `another kind: ${place}`,
      `${place} held ${before} until now, and holds ${kind}.`,
      `${place}\n${JSON.stringify(value)?.slice(0, 800)}`)
  }
}
