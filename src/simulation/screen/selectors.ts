// Which elements of a page a selector means. happy-dom reads the selectors and says what fits, and
// this asks it for less: a list is made in one walk through the page, and is kept until anything in
// that page changes. Its own way noted at each element every question that ever passed it, which
// cost more than the questions. What is found, and in which order, is the same.

import { dom_changes } from './dom'
import { parts_of } from './styles'

type Any = any
type Found = { changes: number; readonly all: Map<string, Any>; readonly first: Map<string, Any> }
// One question: the parts of a selector, and above what nothing counts any more.
type Asked = {
  readonly items: Any[]; readonly scope: Any; readonly top: Any
  readonly ignore: boolean | undefined
}

// happy-dom itself refuses some of these.
const odd = /^[.#[]?\d|[.#]$/
const plain = (selector: unknown): selector is string =>
  typeof selector === 'string' && selector !== '' && !odd.test(selector)
const html = 'http://www.w3.org/1999/xhtml'
const element_type = 1
const document_type = 9
const fragment = 11
const no = -1

const only = (groups: Any[][], ...combinators: string[]) => groups.every((items) =>
  items.every(({ combinator }) => combinators.includes(combinator)))

class Selectors {
  private readonly founds = new WeakMap<object, Found>()

  constructor(
    // Its search as it was, its reader of selectors, its list, and its names for what is inside.
    private readonly own: Any, private readonly Parser: Any, private readonly List: Any,
    private readonly is: Any,
  ) {}

  private attribute(element: Any, name: string): Any {
    const known = element[this.is.attributes][this.is.itemsByName].get(name)
    if (known !== undefined) return known[0] ?? null
    // Names of the page's own elements are kept in small letters.
    return /[A-Z]/.test(name) || element[this.is.namespaceURI] !== html
      ? element[this.is.attributes].getNamedItem(name) : null
  }

  // How much one part of a selector counts for an element that fits it.
  fits_one(item: Any, scope: Any, given: Any, ignore?: boolean): number {
    if (item.isPseudoElement) return no
    const { is } = this
    const element = given[is.nodeType] === fragment ? given.host : given
    if (!element) return no
    let weight = 0
    if (item.tagName) {
      const name = element[is.tagName]
      if (item.tagName !== '*' && item.tagName !== name && item.tagName !== name.toUpperCase()) {
        return no
      }
      weight += 1
    }
    if (item.id) {
      if (item.id !== element.id) return no
      weight += 100
    }
    if (item.classNames) {
      const parts = parts_of(this.attribute(element, 'class')?.[is.value] ?? null)
      for (const name of item.classNames) if (!parts.includes(name)) return no
      weight += 10 * item.classNames.length
    }
    for (const { name, value, regExp } of item.attributes ?? []) {
      const said = this.attribute(element, name)?.[is.value]
      if (said === undefined) return no
      if (value !== null && (said === null || (regExp ? !regExp.test(said) : value !== said))) {
        return no
      }
      weight += 10
    }
    if (!item.pseudos) return weight
    const found = item.matchPseudo(scope, element, ignore)
    return found ? weight + found.priorityWeight : no
  }

  // A selector is read from its end: `at` is the part this element is to fit, `last` the part
  // after it.
  private fits(asked: Asked, at: number, given: Any, last: Any, sum: number): number {
    const { items, scope, top, ignore } = asked
    const item = items[at]
    const climbs = last !== null && (last.combinator === 'none' || last.combinator === 'descendant')
    for (let element = given; ;) {
      const weight = this.fits_one(item, scope, element, ignore)
      const above = element[this.is.parentNode]
      const higher = above && above !== element[this.is.ownerDocument] && above !== top
        ? above : null
      if (weight !== no) {
        if (at === 0) return sum + weight
        const found = this.fits_before(asked, at, element, higher, sum + weight)
        if (found !== no) return found
      }
      if (!climbs || higher === null) return no
      element = higher
    }
  }

  // The part before that one, above the element or beside it.
  private fits_before(asked: Asked, at: number, element: Any, higher: Any, sum: number): number {
    const item = asked.items[at]
    if (item.combinator === 'adjacentSibling') {
      const before = element.previousElementSibling
      return before ? this.fits(asked, at - 1, before, item, sum) : no
    }
    if (item.combinator !== 'subsequentSibling') {
      return higher === null ? no : this.fits(asked, at - 1, higher, item, sum)
    }
    const all = higher?.[this.is.elementArray] ?? []
    for (let one = all.indexOf(element) - 1; one >= 0; one -= 1) {
      const found = this.fits(asked, at - 1, all[one], item, sum)
      if (found !== no) return found
    }
    return no
  }

  private scope_of(node: Any): Any {
    return node[this.is.nodeType] === document_type ? node.documentElement : node
  }

  private read(node: Any, selector: string, ignoreErrors?: boolean): Any[][] {
    const globalMatchFunction = this.matches
    return new this.Parser({ window: node[this.is.window], scope: this.scope_of(node),
      ignoreErrors, globalMatchFunction }).getSelectorGroups(selector)
  }

  readonly matches = (element: Any, selector: Any, options?: Any) => {
    if (!plain(selector) || selector === '*') return this.own.matches(element, selector, options)
    const ignore = options?.ignoreErrors
    const scope = this.scope_of(options?.scope || element)
    for (const items of this.read(element, selector, ignore)) {
      if (items.length === 0) continue
      const asked = { items, scope, top: null, ignore }
      const priorityWeight = this.fits(asked, items.length - 1, element, null, 0)
      if (priorityWeight !== no) return { priorityWeight }
    }
    return null
  }

  // What was found in a part of the page, while nothing in the page changes.
  private found_of(node: Any): Found {
    const changes = dom_changes(node[this.is.window])
    let found = this.founds.get(node)
    if (found === undefined) {
      this.founds.set(node, found = { changes, all: new Map(), first: new Map() })
    }
    if (found.changes !== changes) {
      found.changes = changes
      found.all.clear()
      found.first.clear()
    }
    return found
  }

  // An element counts among those above what is found in it, and is not found itself.
  private root_of(node: Any): Any {
    const type = node[this.is.nodeType]
    return type === element_type || (type === fragment && node.host) ? node : null
  }

  private walk(node: Any, groups: Any[][], one_only: boolean): Any[] {
    const { elementArray, parentNode } = this.is
    const top = this.root_of(node) === null ? node : node[parentNode]
    const scope = this.scope_of(node)
    const all: Asked[] = groups.map((items) => ({ items, scope, ignore: undefined, top }))
    const last = ({ items }: Asked) => items.length - 1
    const found: Any[] = []
    const down = (elements: Any[]): boolean => {
      for (const element of elements) {
        if (all.some((asked) => this.fits(asked, last(asked), element, null, 0) !== no)) {
          found.push(element)
          if (one_only) return true
        }
        const within = element[elementArray]
        if (within.length > 0 && down(within)) return true
      }
      return false
    }
    down(node[elementArray])
    return found
  }

  // happy-dom's own search, for what stands beside something: it finds less than a browser would
  // in rare cases, and is left as it is.
  private by_place(node: Any, groups: Any[][], find: (given: object) => Any): Any[] {
    const rootElement = this.root_of(node)
    const children = rootElement ? [node] : node[this.is.elementArray]
    const places = new Map<string, Any>()
    for (const selectorItems of groups) {
      const given = { scope: this.scope_of(node), rootElement, children, selectorItems,
        cachedItem: {} }
      for (const one of [find(given) ?? []].flat()) {
        if (!places.has(one.documentPosition)) places.set(one.documentPosition, one.element)
      }
    }
    return [...places.keys()].sort().map((place) => places.get(place))
  }

  readonly all = (node: Any, selector: Any) => {
    if (!plain(selector)) return this.own.all(node, selector)
    const { all } = this.found_of(node)
    const known = all.get(selector)
    if (known !== undefined) return known
    const groups = this.read(node, selector)
    const found = new this.List(this.is.illegalConstructor,
      only(groups, 'none', 'descendant', 'child') ? this.walk(node, groups, false)
        : this.by_place(node, groups, this.own.find_all))
    all.set(selector, found)
    return found
  }

  readonly first = (node: Any, selector: Any) => {
    if (!plain(selector)) return this.own.first(node, selector)
    const { first } = this.found_of(node)
    const known = first.get(selector)
    if (known !== undefined) return known
    const groups = this.read(node, selector)
    const [found = null] = only(groups, 'none', 'descendant') ? this.walk(node, groups, true)
      : this.by_place(node, groups, this.own.find_first)
    first.set(selector, found)
    return found
  }
}

export function selectors_fill_in(Search: Any, Parser: Any, Item: Any, List: Any, is: Any): void {
  const selectors = new Selectors({
    all: Search.querySelectorAll.bind(Search), first: Search.querySelector.bind(Search),
    matches: Search.matches.bind(Search), find_all: Search.findAll.bind(Search),
    find_first: Search.findFirst.bind(Search),
  }, Parser, List, is)
  // What it notes at each element, for its own way alone.
  Search.affectsCache = () => {}
  Search.querySelectorAll = selectors.all
  Search.querySelector = selectors.first
  Search.matches = selectors.matches
  Item.prototype.match = function (this: Any, scope: Any, element: Any, ignore?: boolean) {
    const priorityWeight = selectors.fits_one(this, scope, element, ignore)
    return priorityWeight === no ? null : { priorityWeight }
  }
}
