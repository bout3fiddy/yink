import { prng_named } from '../outside/chance'

type Part = { readonly from: number; readonly to: number }
type Open = { readonly at: number; readonly bars: number[]; readonly looks: boolean }

const sign = new RegExp(['\\\\[pP]\\{[^}]*\\}', '\\\\u\\{[^}]*\\}', '\\\\u[\\da-fA-F]{4}',
  '\\\\x[\\da-fA-F]{2}', '\\\\k<\\w+>', '\\\\c[A-Z]', '\\\\[^]', '[^]'].join('|'), 'uy')

function sign_ends(text: string, at: number): number {
  sign.lastIndex = at
  return at + (sign.exec(text)?.[0].length ?? 1)
}

function set_parts(text: string, at: number): { parts: Part[]; ends: number } {
  const parts: Part[] = []
  let next = at + (text[at + 1] === '^' ? 2 : 1)
  while (next < text.length && text[next] !== ']') {
    const from = next
    next = sign_ends(text, from)
    if (text[next] === '-' && text[next + 1] !== ']') next = sign_ends(text, next + 1)
    parts.push({ from, to: next })
  }
  return { parts: parts.length > 1 ? parts : [], ends: next + 1 }
}

function alternatives(from: number, bars: readonly number[], to: number): Part[] {
  if (bars.length === 0) return []
  return [{ from, to: bars[0]! + 1 },
    ...bars.map((bar, at) => ({ from: bar, to: bars[at + 1] ?? to }))]
}

function parts_of(text: string): Part[] {
  const parts: Part[] = []
  const open: Open[] = [{ at: 0, bars: [], looks: false }]
  for (let at = 0; at < text.length;) {
    const one = text[at]!
    if (one === '[') {
      const { parts: more, ends } = set_parts(text, at)
      parts.push(...more)
      at = ends
      continue
    }
    if (one === '(') {
      const begins = /^\((\?(<?[=!]|:|<\w+>|[ims-]+:))?/.exec(text.slice(at))![0].length
      open.push({ at: at + begins, bars: [], looks: /^\(\?<?[=!]/.test(text.slice(at)) })
      at += begins
      continue
    }
    if (one === ')') {
      const { at: from, bars, looks } = open.pop()!
      parts.push(...alternatives(from, bars, at))
      if (looks) parts.push({ from: text.lastIndexOf('(?', from), to: at + 1 })
    } else if (one === '|') open.at(-1)!.bars.push(at)
    else if (one === '^' || one === '$') parts.push({ from: at, to: at + 1 })
    at = sign_ends(text, at)
  }
  const { at: from, bars } = open[0]!
  return [...parts, ...alternatives(from, bars, text.length)]
}

export function pattern_less(literal: string, number: number): string | null {
  const [, text = '', flags = ''] = /^\/([^]*)\/(\w*)$/.exec(literal) ?? []
  if (text === '' || flags.includes('v')) return null
  const parts = parts_of(text)
  const first = prng_named(number, text).below(Math.max(1, parts.length))
  for (let more = 0; more < parts.length; more += 1) {
    const { from, to } = parts[(first + more) % parts.length]!
    const less = text.slice(0, from) + text.slice(to)
    if (less !== '' && less !== text && valid(less, flags)) return `/${less}/${flags}`
  }
  return null
}

function valid(text: string, flags: string): boolean {
  try {
    return new RegExp(text, flags).source.length > 0
  } catch {
    return false
  }
}
