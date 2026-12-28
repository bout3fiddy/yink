// The palette and the scales hold (DESIGN.md): a colour is named once, in the palette at the
// top of styles.css, and every other stylesheet asks for it by name; a corner, a layer, a line,
// a time and the room between things are each a step of their one scale, and a shadow is a lift.
// An agent who wants a colour or a step the palette lacks adds it there, and says in DESIGN.md
// what it is for.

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
// of a video the board exports; a picture cropped for an agent, or of a GIF's frames; and a code
// a camera reads, black on pure white.
const scripts_coloured = new Set([
  'agent_color.ts',
  'cast_art.ts',
  'canvas_video.tsx',
  'crop_render.ts',
  'gif_held.ts',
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

// Where the browser draws squircles the scale's steps are longer (--turn). A part that takes the
// step and not the shape is drawn far too round there: an ask between agents, 2026-12-28.
test('a part that takes a corner of the scale takes its shape with it', () => {
  const shaped = new Set(
    all
      .filter(({ property }) => property === 'corner-shape')
      .map((d) => `${d.sheet} ${d.selector}`),
  )
  const wrong = all.filter(
    ({ sheet, selector, property, value }) =>
      /^border(-[a-z]+)*-radius$/.test(property) &&
      /var\(--corner-(?!hair)/.test(value) &&
      !shaped.has(`${sheet} ${selector}`),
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

test('a layer is named in the one ordered list, or is a step within its own part', () => {
  const step = /^(var\(--layer-[\w-]+\)|-1|0|1|2|auto)$/
  const wrong = all.filter(({ property, value }) => property === 'z-index' && !step.test(value))
  expect(wrong.map(where)).toEqual([])
})

test('a line is a hair, a stroke or a firm line', () => {
  const line = /^(border|outline)(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-width)?$/
  const wrong = all.filter(
    ({ property, value }) => line.test(property) && /(?<![\w.-])\d*\.?\d+px/.test(value),
  )
  expect(wrong.map(where)).toEqual([])
})

// The creatures keep their own time.
const own_time = new Set(['cast.css', 'data_leaf.css'])

test("motion takes the board's times and eases", () => {
  const motion = /^(transition|animation)(-duration|-delay|-timing-function)?$/
  const time = (value: string) =>
    [...value.matchAll(/(?<![\w.(-])(\d*\.?\d+)m?s\b/g)].some((match) => Number(match[1]) !== 0)
  const ease = /(?<![\w-])(ease|ease-in|ease-out|ease-in-out|cubic-bezier)(?![\w-])/
  const wrong = all.filter(
    ({ sheet, property, value }) =>
      !own_time.has(sheet) && motion.test(property) && (time(value) || ease.test(value)),
  )
  expect(wrong.map(where)).toEqual([])
})

// Every way in, out or about is one of the motions at the head of styles.css (DESIGN.md,
// Motion). What is drawn moving keeps its own: the creatures, the lasso's trail, the wash over
// a place, a living sketch, the talk strip, which grows under a held pen, and the strokes of a
// board's tally as they draw.
const own_motions = new Set([
  ...own_time,
  'lasso.css',
  'place_go.css',
  'rail_mark.css',
  'scripts_layer.css',
  'talk.css',
])
// So too a place in an answer reached with the keys: it hops as a sprout swipes under it.
const drawn = new Set(['chat-place-hop', 'chat-place-swipe'])
const keyframes = /@keyframes\s+([\w-]+)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g
const shared = new Set([...styles.matchAll(keyframes)].map((match) => match[1]!))

test('the shared motions stand together at the head of styles.css', () => {
  const first = styles.indexOf('@keyframes')
  const last = [...styles.matchAll(keyframes)].at(-1)!
  const among = styles.slice(first, last.index + last[0].length).replace(keyframes, '')
  expect(among.replace(/\/\*[\s\S]*?\*\//g, '').trim()).toBe('')
})

test('a part moves by the shared motions, and makes none of its own', () => {
  const made = sheets
    .filter(({ name }) => name !== 'styles.css' && !own_motions.has(name))
    .flatMap(({ name, text }) => [...text.matchAll(keyframes)].map((made) => [name, made[1]!]))
    .filter(([, motion]) => !drawn.has(motion!))
  expect(made.map((each) => each.join(' '))).toEqual([])
  const word = new RegExp(
    '^(none|infinite|forwards|backwards|both|normal|reverse|alternate(-reverse)?|paused|' +
      'running|linear|ease(-in|-out|-in-out)?|step-(start|end)|-?\\d*\\.?\\d+(m?s)?)$',
  )
  const named = (value: string) => {
    let bare = value
    while (/[\w-]+\([^()]*\)/.test(bare)) bare = bare.replace(/[\w-]+\([^()]*\)/g, ' ')
    return bare.split(/[\s,]+/).filter((each) => each !== '' && !word.test(each))
  }
  const unknown = all.filter(
    ({ sheet, property, value }) =>
      !own_motions.has(sheet) &&
      /^animation(-name)?$/.test(property) &&
      named(value).some((motion) => !shared.has(motion) && !drawn.has(motion)),
  )
  expect(unknown.map(where)).toEqual([])
})

// Stillness is asked of motion.tsx alone, and a script that moves something takes its time
// from it: no script reads the reader's wish for stillness, or times a motion, by itself.
test('a script moves by the one clock', () => {
  const scripts = readdirSync(dir).filter(
    (name) => /\.tsx?$/.test(name) && !name.includes('.test.') && name !== 'motion.tsx',
  )
  const wrong = scripts.filter((name) => {
    const text = readFileSync(join(dir, name), 'utf8')
    const animates = /\.animate\(/.test(text) && !/\bmotion_ms\b/.test(text)
    return text.includes('prefers-reduced-motion') || animates
  })
  expect(wrong).toEqual([])
})

test('room is a step of the scale: 2px steps to 16, then 4px steps', () => {
  const room = /^(padding|margin|gap|row-gap|column-gap)(-[a-z-]+)?$/
  const off = (px: number) => !(px === 0 || (Math.abs(px) <= 16 && px % 2 === 0) || px % 4 === 0)
  const wrong = all.filter(
    ({ property, value }) =>
      room.test(property) &&
      [...value.matchAll(/(?<![\w.-])(-?\d*\.?\d+)px/g)].some((match) => off(Number(match[1]))),
  )
  expect(wrong.map(where)).toEqual([])
})

// A shadow's layers, split at the commas between them and not at those inside a colour.
function shadow_layers(value: string): string[] {
  const layers = ['']
  let depth = 0
  for (const char of value) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === ',' && depth === 0) layers.push('')
    else layers[layers.length - 1] += char
  }
  return layers.map((layer) => layer.trim())
}

test('a shadow is one of the three lifts; any other is a line or a ring, never a blur', () => {
  const blurred = (layer: string) => {
    if (layer === 'none' || layer.startsWith('var(--lift')) return false
    const lengths = layer
      .replace(/^inset /, '')
      .split(' ')
      .filter((part) => /^-?\d*\.?\d+[a-z%]*$/.test(part))
    return (lengths[2] ?? '0').replace(/[a-z%]+$/, '') !== '0'
  }
  const wrong = all.filter(
    ({ property, value }) => property === 'box-shadow' && shadow_layers(value).some(blurred),
  )
  expect(wrong.map(where)).toEqual([])
})
