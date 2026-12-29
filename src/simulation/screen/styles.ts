import { assert } from '../../shared/assert'
import type { PageWindow } from './dom'

const kept = [
  'display', 'visibility', 'pointer-events', 'position', 'inset', 'z-index', 'overflow',
  'overflow-y', 'clip-path',
] as const
type Name = typeof kept[number]
type Values = Partial<Record<Name, string>>

type Rule = {
  readonly selector: string
  readonly weight: number
  readonly order: number
  readonly when: readonly string[]
  readonly values: Values
  readonly strong: boolean
  readonly classes: readonly string[]
  readonly plain: boolean
  readonly tag: string | null
  readonly names: readonly string[]
  readonly there: readonly string[]
}

type Named = { readonly name: string; readonly value: string; readonly when: readonly string[] }

export type Styles = {
  readonly by_class: Readonly<Record<Name, ReadonlyMap<string, readonly Rule[]>>>
  readonly named: readonly Named[]
  readonly filling: readonly Rule[]
  readonly count: number
}

const edge_to_edge = /^0(px)?$/
const placed = /^(absolute|fixed|relative|sticky)$/

const comment = /\/\*[\s\S]*?\*\//g

function split_at(text: string, sign: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  let quote = ''
  for (let at = 0; at < text.length; at += 1) {
    const one = text[at]!
    if (quote !== '') {
      if (one === quote) quote = ''
    } else if (one === '"' || one === "'") quote = one
    else if ('(['.includes(one)) depth += 1
    else if (')]'.includes(one)) depth -= 1
    else if (one === sign && depth === 0) {
      parts.push(text.slice(from, at))
      from = at + 1
    }
  }
  return [...parts, text.slice(from)].map((part) => part.trim()).filter((part) => part !== '')
}

function weight_of(selector: string): number {
  const plain = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '')
  const ids = plain.match(/#[\w-]+/g)?.length ?? 0
  const parts = plain.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!is|not|has)[\w-]+/g)?.length ?? 0
  const names = plain.replace(/\[[^\]]*\]/g, '').match(/(^|[\s>+~(,])[a-z][\w-]*|::[\w-]+/g)
  return ids * 10_000 + parts * 100 + (names?.length ?? 0)
}

const classes_in = (text: string): string[] =>
  [...text.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].map(([, name]) => name!)

function bare(selector: string): string {
  let text = selector
  for (let last = ''; last !== text;) {
    last = text
    text = text.replace(/:[\w-]+\([^()]*\)/g, '')
  }
  return text
}

function asked_of(selector: string): Pick<Rule, 'classes' | 'plain' | 'tag' | 'names' | 'there'> {
  const all = bare(selector)
  const own = split_at(all.replace(/\s*[>+~]\s*/g, ' '), ' ').at(-1) ?? ''
  const ends = /[\s>+~]$/.test(all) || all === ''
  return {
    classes: ends ? [] : classes_in(own),
    plain: /^\.[\w-]+$/.test(selector),
    tag: ends ? null : /^[a-z][\w-]*/.exec(own)?.[0] ?? null,
    names: ends ? [] : [...own.matchAll(/\[([\w-]+)/g)].map(([, name]) => name!),
    there: classes_in(all),
  }
}

function values_of(body: string): { values: Values; strong: boolean } | null {
  const values: Values = {}
  let strong = false
  for (const line of split_at(body, ';')) {
    const at = line.indexOf(':')
    const name = line.slice(0, at).trim() as Name
    if (!kept.includes(name)) continue
    values[name] = line.slice(at + 1).replace('!important', '').trim()
    if (line.includes('!important')) strong = true
  }
  return Object.keys(values).length === 0 ? null : { values, strong }
}

export function styles_read(css: string): Styles {
  const all: Rule[] = []
  const named: Named[] = []
  let order = 0
  const read = (text: string, when: readonly string[]) => {
    for (let at = 0; at < text.length;) {
      const open = text.indexOf('{', at)
      if (open < 0) return
      let depth = 1
      let end = open + 1
      while (depth > 0 && end < text.length) {
        if (text[end] === '{') depth += 1
        else if (text[end] === '}') depth -= 1
        end += 1
      }
      const head = text.slice(at, open).split(';').at(-1)!.trim()
      const body = text.slice(open + 1, end - 1)
      at = end
      if (/^@(media|container|supports)/.test(head)) read(body, [...when, head])
      if (head.startsWith('@')) continue
      if (head === ':root') {
        named.push(...split_at(body, ';').filter((line) => line.startsWith('--')).map((line) => {
          const [name = '', ...value] = line.split(':')
          return { name: name.trim(), value: value.join(':').trim(), when }
        }))
      }
      const found = values_of(body)
      if (found === null) continue
      for (const selector of split_at(head, ',')) {
        if (/::|:(hover|active|focus)/.test(selector)) continue
        all.push({
          selector, weight: weight_of(selector), order: ++order, when, ...found,
          ...asked_of(selector),
        })
      }
    }
  }
  read(css.replace(comment, ''), [])
  assert(order > 100, 'the stylesheets say what is shown')
  const filling = all.filter(({ values }) => edge_to_edge.test(values.inset ?? ''))
  const by_class = Object.fromEntries(kept.map((name) => [name, new Map<string, Rule[]>()])) as
    Record<Name, Map<string, Rule[]>>
  for (const rule of all) {
    const [first = ''] = rule.classes
    for (const name of Object.keys(rule.values) as Name[]) {
      const known = by_class[name].get(first)
      if (known === undefined) by_class[name].set(first, [rule])
      else known.push(rule)
    }
  }
  return { by_class, named, filling, count: order }
}

type Seen = {
  readonly gone: boolean
  readonly visible: boolean
  readonly takes: boolean
  readonly inert: boolean
}
const plain: Seen = { gone: false, visible: true, takes: true, inert: false }

type Layer = { readonly of: Element; readonly height: number }
const in_line = -0.5

const said_in: Readonly<Record<Name, RegExp>> = {
  'display': /display/, 'visibility': /visibility/, 'pointer-events': /pointer-events/,
  'position': /position/, 'inset': /inset|top|right|bottom|left/, 'z-index': /z-index/,
  'overflow': /overflow/, 'overflow-y': /overflow/, 'clip-path': /clip-path/,
}

const parts_known = new Map<string, readonly string[]>()
const parts_most = 20_000
export function parts_of(text: string | null): readonly string[] {
  if (text === null || text === '') return []
  let known = parts_known.get(text)
  if (known !== undefined) return known
  if (parts_known.size > parts_most) parts_known.clear()
  known = [...new Set(text.split(/\s+/))].filter((one) => one !== '')
  parts_known.set(text, known)
  return known
}

const unread_all = new Set<string>()
export const selectors_unread = (): string[] => [...unread_all]

export class Look {
  private readonly known = new Map<Element, Seen>()
  private readonly unread = unread_all
  private readonly conditions = new Map<string, boolean>()
  private readonly layers_known = new Map<Element, readonly Layer[]>()
  private readonly scrolls_known = new Map<Element, boolean>()
  private covers_known: readonly Element[] | null = null
  private classed_known: ReadonlyMap<string, readonly Element[]> | null = null

  constructor(
    private readonly window: PageWindow,
    private readonly styles: Styles,
  ) {}

  private holds(when: string): boolean {
    let held = this.conditions.get(when)
    if (held !== undefined) return held
    if (when.startsWith('@supports')) held = !when.includes('corner-shape')
    else {
      const asked = when.replace(/^@(media|container)\s*([a-z]+\s*(?=\())?/, '')
      held = this.window.matchMedia(asked).matches
    }
    this.conditions.set(when, held)
    return held
  }

  named(name: string): string {
    return this.styles.named.filter((one) => one.name === name &&
      one.when.every((when) => this.holds(when))).at(-1)?.value ?? ''
  }

  private get classed(): ReadonlyMap<string, readonly Element[]> {
    if (this.classed_known !== null) return this.classed_known
    const classed = new Map<string, Element[]>()
    for (const one of this.window.document.querySelectorAll('[class]')) {
      const element = one as unknown as Element
      for (const name of parts_of(element.getAttribute('class'))) {
        const known = classed.get(name)
        if (known === undefined) classed.set(name, [element])
        else known.push(element)
      }
    }
    return this.classed_known = classed
  }

  private value(element: Element, name: Name): string | null {
    const style = element.getAttribute('style')
    const own = style !== null && said_in[name].test(style)
      ? (element as HTMLElement).style?.getPropertyValue?.(name) : ''
    const classes = parts_of(element.getAttribute('class'))
    const rules = this.styles.by_class[name]
    let best: Rule | null = null
    for (let at = -1; at < classes.length; at += 1) {
      for (const rule of rules.get(at < 0 ? '' : classes[at]!) ?? []) {
        const over = best === null ? 1 : Number(rule.strong) - Number(best.strong) ||
          rule.weight - best.weight || rule.order - best.order
        if (over > 0 && rule.when.every((when) => this.holds(when)) &&
          this.matches(element, classes, rule)) best = rule
      }
    }
    return own && !best?.strong ? own : best?.values[name] ?? null
  }

  private matches(element: Element, classes: readonly string[], rule: Rule): boolean {
    if (rule.classes.some((name) => !classes.includes(name))) return false
    if (rule.plain) return true
    if (rule.tag !== null && element.localName !== rule.tag) return false
    if (rule.names.some((name) => !element.hasAttribute(name))) return false
    if (element.isConnected && rule.there.some((name) => !this.classed.has(name))) return false
    if (this.unread.has(rule.selector)) return false
    try {
      return element.matches(rule.selector)
    } catch {
      this.unread.add(rule.selector)
      return false
    }
  }

  private look(element: Element): Seen {
    const known = this.known.get(element)
    if (known !== undefined) return known
    const above = element.parentElement === null ? plain : this.look(element.parentElement)
    let found = above
    if (!above.gone) {
      const visibility = this.value(element, 'visibility') ?? 'inherit'
      const events = this.value(element, 'pointer-events') ?? 'inherit'
      found = {
        gone: element.hasAttribute('hidden') || this.value(element, 'display') === 'none',
        visible: visibility === 'inherit' ? above.visible : visibility === 'visible',
        takes: events === 'inherit' ? above.takes : events !== 'none',
        inert: above.inert || element.hasAttribute('inert'),
      }
    }
    this.known.set(element, found)
    return found
  }

  scrolls(element: Element): boolean {
    let known = this.scrolls_known.get(element)
    if (known !== undefined) return known
    const how = this.value(element, 'overflow-y') ?? this.value(element, 'overflow') ?? ''
    known = /(auto|scroll)$/.test(how)
    this.scrolls_known.set(element, known)
    return known
  }

  placed_in(element: Element): Element | null {
    let at = element.parentElement
    while (at !== null && at.tagName !== 'BODY') {
      if (!['static', null].includes(this.value(at, 'position'))) return at
      at = at.parentElement
    }
    return at
  }

  drawn(element: Element): boolean {
    const { gone, visible } = this.look(element)
    return !gone && visible
  }

  pressed(element: Element): boolean {
    const { takes, inert } = this.look(element)
    return takes && !inert && this.drawn(element)
  }

  read_out_only(element: Element): boolean {
    return this.value(element, 'clip-path') === 'inset(50%)'
  }

  private number(value: string | null): number | null {
    const [, name] = /^var\((--[\w-]+)\)$/.exec(value ?? '') ?? []
    if (name !== undefined) return this.number(this.named(name))
    return /^-?\d+$/.test(value ?? '') ? Number(value) : null
  }

  private layers(element: Element): readonly Layer[] {
    const known = this.layers_known.get(element)
    if (known !== undefined) return known
    const above = element.parentElement === null ? [{ of: element, height: in_line }]
      : this.layers(element.parentElement)
    let found = above
    if (placed.test(this.value(element, 'position') ?? '')) {
      const height = this.number(this.value(element, 'z-index'))
      const outer = above.slice(0, -1)
      found = height === null ? [...outer, { of: element, height: 0 }]
        : [...outer, { of: element, height }, { of: element, height: in_line }]
    }
    this.layers_known.set(element, found)
    return found
  }

  private lies_over(cover: Element, element: Element): boolean {
    const [mine, others] = [this.layers(cover), this.layers(element)]
    for (let at = 0; at < Math.min(mine.length, others.length); at += 1) {
      const [one, other] = [mine[at]!, others[at]!]
      if (one.of === other.of && one.height === other.height && at + 1 < mine.length &&
        at + 1 < others.length) continue
      if (one.height !== other.height) return one.height > other.height
      break
    }
    return (element.compareDocumentPosition(cover) & 4) !== 0
  }

  private get covers(): readonly Element[] {
    if (this.covers_known !== null) return this.covers_known
    const all = new Set(this.styles.filling.flatMap((rule) => this.fitting(rule)))
    this.covers_known = [...all].filter((one) => this.pressed(one) &&
      edge_to_edge.test(this.value(one, 'inset') ?? '') &&
      /^(absolute|fixed)$/.test(this.value(one, 'position') ?? ''))
    return this.covers_known
  }

  private fitting(rule: Rule): readonly Element[] {
    if (rule.there.some((name) => !this.classed.has(name))) return []
    const [first] = rule.classes
    const all = first !== undefined ? this.classed.get(first)!
      : [...this.window.document.querySelectorAll(rule.selector)] as unknown as Element[]
    return rule.plain ? all
      : all.filter((one) => this.matches(one, parts_of(one.getAttribute('class')), rule))
  }

  shades(): readonly Element[] {
    return this.covers.filter((one) => one.childElementCount === 0 && one.textContent === '')
  }

  covered_by(element: Element): Element | null {
    const dialog = element.closest('dialog[open]')
    return this.covers.find((cover) => {
      if (cover.contains(element) || element.contains(cover)) return false
      if (cover.closest('dialog[open]') !== dialog) return false
      const around = this.value(cover, 'position') === 'fixed' ? null : this.placed_in(cover)
      if (around !== null && !around.contains(element)) return false
      return this.lies_over(cover, element)
    }) ?? null
  }
}
