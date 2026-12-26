// Changes Yink's source as it is packed, for two questions about the simulation itself: which lines
// of Yink did the runs reach, and would they notice if one of those lines were wrong? The second is
// asked by breaking them one at a time. Nothing here is known of any real bug.

import ts from 'typescript'
import { assert } from '../../shared/assert'
import type { Instrument } from './pack'
import { pattern_less } from './patterns'

export type Line = { readonly file: string; readonly line: number }
export type BreakKind =
  | 'condition turned around'
  | 'second part of a condition left out'
  | 'limit moved by one'
  | 'statement left out'
  | 'answer turned around'
  | 'not waited for'
  // Most real bugs are of these kinds: something that comes seldom was not thought of.
  | 'taken for false'
  | 'taken for true'
  | 'left out where nothing is there'
  | 'a failure not caught'
  | 'part of a pattern left out'
  | 'one of a list left out'

export type Break = Line & {
  readonly kind: BreakKind
  readonly text: string
  // The counted statement it is in: without it being reached, the break is not either.
  readonly statement: number
}

export type Marked = {
  readonly instrument: Instrument
  // Only for comparing mutation experiments on the same product, after packing all files.
  readonly source_id: () => string
  // By number: `__reached[n]` counts how often a statement ran.
  readonly statements: Line[]
  // By number, from 1. What `probes_make` gives breaks the one whose number it is told.
  readonly breaks: Break[]
}

type Edit = { at: number; order: number; text: string; skip?: number }

const uncounted = new Set([
  ts.SyntaxKind.ImportDeclaration, ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.InterfaceDeclaration, ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.FunctionDeclaration, ts.SyntaxKind.ClassDeclaration, ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ModuleDeclaration, ts.SyntaxKind.EmptyStatement, ts.SyntaxKind.Block,
  ts.SyntaxKind.ImportEqualsDeclaration,
])
// What the pack writes around the last part of a command, which has a statement in it that is none
// of Yink's own.
export const entry_begins = 'export const finished = (async () => {'
// Each comparison is made by a function that is told which one it is.
const limits = new Map([
  [ts.SyntaxKind.LessThanToken, '__less'], [ts.SyntaxKind.LessThanEqualsToken, '__at_most'],
  [ts.SyntaxKind.GreaterThanToken, '__more'], [ts.SyntaxKind.GreaterThanEqualsToken, '__at_least'],
])

// How a break mattered in a run, in `met`: any number above 0 says that it did.
export const [met_plainly, met_as_given] = [1, 2]

// What the changed source calls wherever it may be broken, by the names it has there. `broken[0]`
// is the number of the break that is made now. Where a break would have come to something else
// than what is right, `met` says so: a limit moved by one matters only once something stands right
// at the limit, and the second part of a condition only once it says otherwise than the first.
export function probes_make(broken: Int32Array, met: Uint8Array) {
  const judged = (at: number, right: boolean, wrong: boolean): boolean => {
    if (right !== wrong) met[at] = met_plainly
    return broken[0] === at ? wrong : right
  }
  return {
    __less: (at: number, a: number, b: number) => judged(at, a < b, a <= b),
    __at_most: (at: number, a: number, b: number) => judged(at, a <= b, a < b),
    __more: (at: number, a: number, b: number) => judged(at, a > b, a >= b),
    __at_least: (at: number, a: number, b: number) => judged(at, a >= b, a > b),
    __turned: (at: number, value: unknown) => judged(at, !!value, !value),
    // Three breaks of one condition: turned around, never so, always so.
    __choice: (at: number, value: unknown) => {
      const right = !!value
      met[at] = met_plainly
      met[right ? at + 1 : at + 2] = met_plainly
      const one = broken[0]! - at
      return one === 0 ? !right : one === 1 ? false : one === 2 ? true : right
    },
    // What is to be done when something fails is not done: it fails.
    __caught: (at: number, act: unknown) => typeof act !== 'function' ? act
      : (error: unknown) => {
        met[at] = met_plainly
        if (broken[0] === at) throw error
        return (act as (error: unknown) => unknown)(error)
      },
    __pattern: (at: number, right: RegExp, wrong: RegExp) =>
      new JudgedPattern(right, wrong, at, broken, met),
    __whole: (at: number) => judged(at, true, false),
    // Left out, the second part is taken for true after an `and`, and for false after an `or`.
    __second: (at: number, left_out: boolean, value: unknown) => {
      if (!value === left_out) met[at] = met_plainly
      return value
    },
    // The same where what comes of it is not only asked whether it is so, but shown, given on or
    // kept: there an element or an object is something else than a plain “true”. That it matters
    // for this alone is kept apart.
    __given: (at: number, left_out: boolean, value: unknown) => {
      if (!value === left_out) met[at] = met_plainly
      else if (value !== left_out && met[at] === 0) met[at] = met_as_given
      return value
    },
  }
}
export const probe_names = [
  '__less', '__at_most', '__more', '__at_least', '__turned', '__whole', '__second',
  '__given', '__choice', '__caught', '__pattern',
] as const

// A pattern, and the same with a part of it left out. Which of the two is meant is asked each time
// it is used, and where they say something else of a text, the break matters.
class JudgedPattern extends RegExp {
  // What JavaScript makes of it by itself is a plain one.
  static override get [Symbol.species]() {
    return RegExp
  }

  constructor(
    right: RegExp,
    private readonly wrong: RegExp,
    private readonly at: number,
    private readonly broken: Int32Array,
    private readonly met: Uint8Array,
  ) {
    super(right.source, right.flags)
  }

  private get is_broken(): boolean {
    return this.broken[0] === this.at
  }

  override exec(text: string): RegExpExecArray | null {
    if (!this.is_broken && this.met[this.at] !== 0) return super.exec(text)
    this.wrong.lastIndex = this.lastIndex
    const less = this.wrong.exec(text)
    const own = super.exec(text)
    if (!same_found(own, less)) this.met[this.at] = met_plainly
    if (!this.is_broken) return own
    this.lastIndex = this.wrong.lastIndex
    return less
  }

  override [Symbol.split](text: string, limit?: number): string[] {
    const own = RegExp(this.source, this.flags)[Symbol.split](text, limit)
    const less = this.wrong[Symbol.split](text, limit)
    if (own.join('\0') !== less.join('\0')) this.met[this.at] = met_plainly
    return this.is_broken ? less : own
  }
}

const same_found = (a: RegExpExecArray | null, b: RegExpExecArray | null): boolean =>
  a === null || b === null ? a === b
    : a.index === b.index && a.length === b.length && a.every((one, at) => one === b[at])

// Two breaks of one condition stand beside each other. Of the two the one that comes in fewer runs
// is like a real bug: nobody thought of it.
export const of_two = { 'taken for false': 1, 'taken for true': -1 } as const
// Whoever turns something plain around sees it at once, and no real bug is like that.
export const unlike_bugs: ReadonlySet<BreakKind> =
  new Set(['condition turned around', 'answer turned around'])
const text_max = 90
const awaited_chars_max = 160

export function marked(breaking: boolean, wanted: (file: string) => boolean): Marked {
  const statements: Line[] = [{ file: '', line: 0 }]
  const breaks: Break[] = [{
    file: '', line: 0, kind: 'statement left out', text: '', statement: 0,
  }]
  // A file that the board and the pages both have is counted once: a statement of it is reached
  // when either of them reached it.
  const made = new Map<string, { source: string; text: string }>()
  const instrument: Instrument = (file, source) => {
    if (!wanted(file)) return source
    const before = made.get(file)
    if (before !== undefined) {
      assert(before.source === source, 'a file is the same wherever it is packed')
      return before.text
    }
    const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind)
    const edits: Edit[] = []
    const visitor = new Visitor(file, tree, statements, breaking ? breaks : null, edits)
    visitor.list(tree.statements)
    const text = edited(source, edits)
    made.set(file, { source, text })
    return text
  }
  const source_id = () => {
    const files = [...made.keys()].sort().map((file) =>
      [file, Bun.hash(made.get(file)!.source).toString(36)])
    return Bun.hash(JSON.stringify(files)).toString(36)
  }
  return { instrument, statements, breaks, source_id }
}

function edited(source: string, edits: Edit[]): string {
  edits.sort((a, b) => a.at - b.at || a.order - b.order)
  let text = ''
  let from = 0
  for (const { at, text: added, skip = 0 } of edits) {
    text += source.slice(from, at) + added
    from = at + skip
  }
  return text + source.slice(from)
}

class Visitor {
  private statement = 0
  // What opens at a place comes after what opened there before it, and what closes, before it. So
  // whatever has something inside it writes both its own ends first.
  private opened = 0
  private closed = 0

  constructor(
    private readonly file: string,
    private readonly tree: ts.SourceFile,
    private readonly statements: Line[],
    // Null where nothing may be broken.
    private breaks: Break[] | null,
    private readonly edits: Edit[],
  ) {}

  // Counts what runs in it, and breaks nothing of it.
  private unbroken(node: ts.Node | undefined): void {
    if (node === undefined) return
    const { breaks } = this
    this.breaks = null
    this.visit(node)
    this.breaks = breaks
  }

  private line(node: ts.Node): number {
    return this.tree.getLineAndCharacterOfPosition(node.getStart(this.tree)).line + 1
  }

  private open(node: ts.Node, text: string): void {
    this.edits.push({ at: node.getStart(this.tree), order: 1e6 + this.opened++, text })
  }

  private close(node: ts.Node, text: string): void {
    this.edits.push({ at: node.getEnd(), order: -this.closed++, text })
  }

  private count(node: ts.Node): string {
    this.statement = this.statements.length
    this.statements.push({ file: this.file, line: this.line(node) })
    return `__reached[${this.statement}]++`
  }

  // The number of a new break.
  private broken(node: ts.Node, kind: BreakKind): number {
    const text = node.getText(this.tree).replace(/\s+/g, ' ').slice(0, text_max)
    this.breaks!.push({
      file: this.file, line: this.line(node), kind, text, statement: this.statement,
    })
    return this.breaks!.length - 1
  }

  list(nodes: readonly ts.Statement[]): void {
    nodes.forEach((node, at) => {
      const words = at === 0 && ts.isExpressionStatement(node) &&
        ts.isStringLiteral(node.expression)
      const ambient = ts.canHaveModifiers(node) &&
        ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword)
      if (ambient) return
      const added = this.tree.text.startsWith(entry_begins, node.getStart(this.tree))
      const counted = !uncounted.has(node.kind) && !words && !added
      if (counted) this.open(node, `${this.count(node)};`)
      this.visit(node)
    })
  }

  // The one statement of an `if` or a loop, which may have no braces.
  private body(node: ts.Statement): void {
    if (ts.isBlock(node)) return this.visit(node)
    this.open(node, `{${this.count(node)};`)
    this.close(node, '}')
    this.visit(node)
  }

  private inner = (node: ts.Node): void => this.visit(node)

  private visit(node: ts.Node): void {
    const before = this.statement
    if (ts.isTypeNode(node)) return
    if (ts.isBlock(node) || ts.isModuleBlock(node)) this.list(node.statements)
    else if (ts.isCaseOrDefaultClause(node)) {
      if (ts.isCaseClause(node)) this.visit(node.expression)
      this.list(node.statements)
    } else if (ts.isIfStatement(node)) this.choice(node)
    else if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) || ts.isDoStatement(node)) {
      // What decides how long a loop goes on is never broken: it would not end.
      this.body(node.statement)
      if (ts.isForOfStatement(node)) this.visit(node.expression)
      else if (!ts.isForStatement(node)) this.unbroken(node.expression)
      else for (const part of [node.initializer, node.condition, node.incrementor]) {
        this.unbroken(part)
      }
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      this.open(node.body, `(${this.count(node.body)}, `)
      this.close(node.body, ')')
      this.visit(node.body)
    } else if (is_assertion(node)) {
      // What Yink checks of itself is never broken.
      for (const given of (node as ts.CallExpression).arguments) this.unbroken(given)
    } else this.expression(node)
    this.statement = before
  }

  private choice(node: ts.IfStatement): void {
    if (this.breaks !== null) this.chosen(node.expression)
    this.visit(node.expression)
    this.body(node.thenStatement)
    if (node.elseStatement) this.body(node.elseStatement)
  }

  private chosen(condition: ts.Expression): void {
    const at = this.broken(condition, 'condition turned around')
    this.broken(condition, 'taken for false')
    this.broken(condition, 'taken for true')
    this.open(condition, `__choice(${at}, (`)
    this.close(condition, '))')
  }

  private expression(node: ts.Node): void {
    if (this.breaks !== null) this.break_in(node)
    ts.forEachChild(node, this.inner)
  }

  private break_in(node: ts.Node): void {
    if (ts.isExpressionStatement(node) && left_out(node.expression)) {
      this.open(node, `if (__whole(${this.broken(node, 'statement left out')})) {`)
      this.close(node, '}')
    } else if (ts.isConditionalExpression(node)) this.chosen(node.condition)
    else if (ts.isReturnStatement(node) && node.expression !== undefined) {
      const { kind } = node.expression
      if (kind !== ts.SyntaxKind.TrueKeyword && kind !== ts.SyntaxKind.FalseKeyword) return
      this.open(node.expression, `__turned(${this.broken(node, 'answer turned around')}, `)
      this.close(node.expression, ')')
    } else if (ts.isBinaryExpression(node)) this.break_binary(node)
    else if (ts.isTryStatement(node)) this.break_catch(node.catchClause)
    else if (ts.isCallExpression(node)) this.break_caught(node)
    else if (ts.isRegularExpressionLiteral(node)) this.break_pattern(node)
    else if (ts.isArrayLiteralExpression(node)) this.break_list(node)
    else if (ts.isAwaitExpression(node)) {
      const text = node.expression.getText(this.tree)
      if (text.length > awaited_chars_max || /=>|function|await/.test(text)) return
      this.open(node, `(!__whole(${this.broken(node, 'not waited for')}) ? ${text} : `)
      this.close(node, ')')
    }
  }

  private break_catch(clause: ts.CatchClause | undefined): void {
    if (clause === undefined) return
    const { variableDeclaration: caught, block } = clause
    if (caught !== undefined && !ts.isIdentifier(caught.name)) return
    const name = caught === undefined ? '__error' : caught.name.getText(this.tree)
    const begins = block.getStart(this.tree)
    const at = this.broken(clause, 'a failure not caught')
    if (caught === undefined) this.edits.push({ at: begins, order: 0, text: `(${name}) ` })
    this.edits.push({ at: begins + 1, order: -1e6, text: `if (!__whole(${at})) throw ${name};` })
  }

  private break_caught({ expression, arguments: [act, more] }: ts.CallExpression): void {
    if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'catch') return
    if (act === undefined || more !== undefined) return
    this.open(act, `__caught(${this.broken(act, 'a failure not caught')}, `)
    this.close(act, ')')
  }

  private break_pattern(node: ts.RegularExpressionLiteral): void {
    const text = node.getText(this.tree)
    const less = pattern_less(text, node.pos)
    if (less === null) return
    this.open(node, `__pattern(${this.broken(node, 'part of a pattern left out')}, `)
    this.close(node, `, ${less})`)
  }

  // A list of plain words or numbers: which one is left out is decided by where it stands.
  private break_list({ elements }: ts.ArrayLiteralExpression): void {
    const plain = elements.length > 1 && elements.every((one) =>
      ts.isStringLiteral(one) || ts.isNumericLiteral(one))
    if (!plain) return
    const one = elements[elements.pos % elements.length]!
    this.open(one, `...(__whole(${this.broken(one, 'one of a list left out')}) ? [`)
    this.close(one, '] : [])')
  }

  private break_binary({ operatorToken, left, right }: ts.BinaryExpression): void {
    const { kind } = operatorToken
    if (kind === ts.SyntaxKind.QuestionQuestionToken) {
      const at = this.broken(right, 'left out where nothing is there')
      this.open(right, `(__whole(${at}) ? (`)
      this.close(right, ') : undefined)')
      return
    }
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) {
      const and = kind === ts.SyntaxKind.AmpersandAmpersandToken
      const at = this.broken(right, 'second part of a condition left out')
      const how = only_asked(right) ? '__second' : '__given'
      this.open(right, `(__broken[0] === ${at} ? ${and} : ${how}(${at}, ${and}, `)
      this.close(right, '))')
      return
    }
    const compare = limits.get(kind)
    if (compare === undefined) return
    const broken = this.broken(left.parent, 'limit moved by one')
    this.open(left, `${compare}(${broken}, `)
    const at = operatorToken.getStart(this.tree)
    this.edits.push({ at, order: 0, text: ',', skip: operatorToken.getEnd() - at })
    this.close(right, ')')
  }
}

// Whether nothing comes of a value but a yes or a no.
function only_asked(node: ts.Expression): boolean {
  const above = node.parent
  if (ts.isParenthesizedExpression(above)) return only_asked(above)
  if (ts.isPrefixUnaryExpression(above)) return above.operator === ts.SyntaxKind.ExclamationToken
  if (ts.isIfStatement(above) || ts.isWhileStatement(above) || ts.isDoStatement(above)) {
    return above.expression === node
  }
  if (ts.isConditionalExpression(above)) return above.condition === node || only_asked(above)
  if (ts.isForStatement(above)) return above.condition === node
  if (!ts.isBinaryExpression(above)) return false
  const { kind } = above.operatorToken
  if (kind === ts.SyntaxKind.AmpersandAmpersandToken && above.left === node) return true
  return (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken) &&
    only_asked(above)
}

function is_assertion(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
    node.expression.text === 'assert'
}

// Statements whose loss could go unseen: something is called, set or waited for.
function left_out(node: ts.Expression): boolean {
  if (is_assertion(node) || ts.isStringLiteral(node)) return false
  if (ts.isCallExpression(node)) return node.expression.kind !== ts.SyntaxKind.SuperKeyword
  return ts.isBinaryExpression(node) || ts.isAwaitExpression(node) ||
    ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node) ||
    ts.isDeleteExpression(node) || ts.isVoidExpression(node)
}
