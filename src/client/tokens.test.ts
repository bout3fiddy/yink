// The palette and the corners hold (DESIGN.md): a colour is named once, in the palette at the
// top of styles.css, and every other stylesheet asks for it by name; a corner is a step of the
// one scale. An agent who wants a colour or a corner the palette lacks adds it there, and says
// in DESIGN.md what it is for.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dir
const styles = readFileSync(join(dir, 'styles.css'), 'utf8')
const palette_at = styles.indexOf(':root {')
const palette_end = styles.indexOf('\n}\n', palette_at)
const palette = styles.slice(palette_at, palette_end)

const sheets = readdirSync(dir)
  .filter((name) => name.endsWith('.css'))
  .map((name) => {
    const text = readFileSync(join(dir, name), 'utf8')
    if (name !== 'styles.css') return { name, text }
    // The palette is where colours are named: everything after it asks for them.
    return { name, text: text.slice(0, palette_at) + text.slice(palette_end) }
  })

// What a script draws or sends away carries its own colours, as a stylesheet cannot reach it:
// an agent's own colour, picked by its name; the cast, drawn on the landing page; the picture
// of a video the board exports; a picture cropped for an agent; and a code a camera reads,
// black on pure white.
const scripts_coloured = new Set([
  'agent_color.ts',
  'cast_art.ts',
  'canvas_video.tsx',
  'crop_render.ts',
  'qr_code.tsx',
])

const named = ['white', 'black', 'red', 'green', 'blue', 'gray', 'grey', 'silver', 'orange']
named.push('yellow', 'purple', 'pink', 'brown', 'navy', 'teal')
const raw = new RegExp(
  [
    '#[0-9a-fA-F]{3,8}\\b',
    '\\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(',
    `(?<![-\\w])(${named.join('|')})(?![-\\w])`,
  ].join('|'),
)

type Declaration = { sheet: string; selector: string; property: string; value: string }

// Every declaration with its innermost selector; comments and quoted words left out.
function declarations(sheet: string, text: string): Declaration[] {
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(["'])(?:(?!\1)[^\\]|\\.)*\1/g, "''")
  const found: Declaration[] = []
  const open: string[] = []
  for (const match of bare.matchAll(/([^{};]+)\{|\}|([-\w]+)\s*:\s*([^;{}]+);/g)) {
    if (match[1] !== undefined) open.push(match[1].trim().replace(/\s+/g, ' '))
    else if (match[0] === '}') open.pop()
    else {
      const value = match[3]!.trim().replace(/\s+/g, ' ')
      found.push({ sheet, selector: open.at(-1) ?? '', property: match[2]!, value })
    }
  }
  return found
}

const all = sheets.flatMap(({ name, text }) => declarations(name, text))
const where = (each: Declaration) =>
  `${each.sheet} ${each.selector} { ${each.property}: ${each.value} }`

test('a colour is named once, in the palette: every stylesheet asks for it by name', () => {
  expect(all.filter(({ value }) => raw.test(value)).map(where)).toEqual([])
})

test('a script names no colour but where a stylesheet cannot reach', () => {
  const wrong = readdirSync(dir)
    .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.'))
    .filter((name) => !scripts_coloured.has(name))
    .flatMap((name) =>
      readFileSync(join(dir, name), 'utf8')
        .split('\n')
        .map((line, at) => ({ line, at }))
        .filter(({ line }) => !line.trim().startsWith('//'))
        .filter(({ line }) => /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?!\w)|\brgba?\(/.test(line))
        .map(({ line, at }) => `${name}:${at + 1} ${line.trim()}`),
    )
  expect(wrong).toEqual([])
})

test('a corner is a step of the one scale, a full round, a circle or none', () => {
  const step =
    /^(var\(--corner-(hair|2xs|xs|s|m|l|xl|2xl|3xl|card|sheet)\)|var\(--round\)|50%|0|inherit)$/
  const wrong = all.filter(
    ({ property, value }) =>
      /^border(-[a-z]+)*-radius$/.test(property) &&
      !value.split(' ').every((part) => step.test(part)),
  )
  expect(wrong.map(where)).toEqual([])
})

test('the scale holds each step the stylesheets ask for, and nothing they do not', () => {
  const defined = [...palette.matchAll(/^\s*(--corner-[\w-]+):/gm)].map((match) => match[1]!)
  const asked = new Set(
    all.flatMap(({ value }) => [...value.matchAll(/var\((--corner-[\w-]+)\)/g)].map((m) => m[1]!)),
  )
  expect(defined.filter((name) => !asked.has(name))).toEqual([])
  expect([...asked].filter((name) => !defined.includes(name))).toEqual([])
})
