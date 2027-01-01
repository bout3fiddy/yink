import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dir
const files = readdirSync(dir)
const sources = files
  .filter((name) => name.endsWith('.tsx') && !name.includes('.test.') && name !== 'button.tsx')
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
const sheets = files
  .filter((name) => name.endsWith('.css') && name !== 'buttons.css')
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
const buttons_css = readFileSync(join(dir, 'buttons.css'), 'utf8')

const apart = new Set([
  'lines__row',
  'lines__agent',
  'lines__opened',
  'lines__checked',
  'chat__place',
  'place-walk__here',
  'media__tile',
  'gifs__tile',
  'visual-option',
  'visual-place',
  'pages__item',
  'pages__front',
  'talk-card__fold',
  'pages__rename',
  'agent-marks__marker',
  'scripts__marker',
  'views__pill',
  'views__button',
  'chat-toggle__button',
  'chat__newest',
  'pages-pill__button',
  'rail-toggle',
  'strip__button',
  'chat__switch',
  'title__board',
  'folders__page',
  'folders__name',
  'visually-hidden',
  'dw-word',
  'dw-action',
  'dw-metric',
  'dw-row',
  'dv-lane',
  'dw-nav__word',
])

function tags(text: string, name: string): { classes: string[]; at: number }[] {
  const found: { classes: string[]; at: number }[] = []
  for (const match of text.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
    const rest = text.slice(match.index! + match[0].length)
    const end = rest.indexOf('<')
    const tag = end < 0 ? rest : rest.slice(0, end)
    const named = /className=(?:"([^"]*)"|\{`([^`]*)`\}|\{([^}]*)\})/.exec(tag)
    const words = named ? (named[1] ?? named[2] ?? named[3] ?? '') : ''
    const classes = words
      .replace(/\$\{[^}]*\}/g, ' ')
      .split(/[\s'"`?:]+/)
      .filter((word) => /^[a-z][\w-]*$/.test(word))
    found.push({ classes, at: match.index! })
  }
  return found
}

const line = (text: string, at: number) => text.slice(0, at).split('\n').length

test('every button is a Button, but a card, a marker or a stone over the drawing', () => {
  const bare = sources.flatMap(({ name, text }) =>
    tags(text, 'button')
      .filter(({ classes }) => !classes.some((name) => apart.has(name)))
      .map(({ classes, at }) => `${name}:${line(text, at)} ${classes.join(' ')}`),
  )
  expect(bare).toEqual([])
})

test('every danger word asks through ConfirmDelete', () => {
  const danger = sources.filter(({ text }) => /kind=(?:"danger"|\{[^}]*'danger')/.test(text))
  const asks = /import \{[^}]*\b(ConfirmDelete|Question)\b[^}]*\} from '\.\/confirm_delete'/
  const unasked = danger.filter(
    ({ name, text }) => name !== 'confirm_delete.tsx' && !asks.test(text),
  )
  expect(danger.length).toBeGreaterThan(2)
  expect(unasked.map(({ name }) => name)).toEqual([])
})

type Declaration = { sheet: string; selector: string; property: string; value: string }

function declarations(sheet: string, text: string): Declaration[] {
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: Declaration[] = []
  const open: { selector: string; at: number }[] = []
  let from = 0
  for (const match of plain.matchAll(/[{}]/g)) {
    const at = match.index!
    if (match[0] === '{') {
      open.push({ selector: plain.slice(from, at).trim().replace(/\s+/g, ' '), at: at + 1 })
    } else {
      const rule = open.pop()!
      const body = plain.slice(rule.at, at)
      if (!body.includes('{')) {
        const selectors = rule.selector.split(';').at(-1)!.trim()
        for (const selector of split_selectors(selectors)) {
          for (const part of body.split(';')) {
            const colon = part.indexOf(':')
            if (colon < 0) continue
            found.push({
              sheet,
              selector,
              property: part.slice(0, colon).trim(),
              value: part
                .slice(colon + 1)
                .trim()
                .replace(/\s+/g, ' '),
            })
          }
        }
      }
    }
    from = at + 1
  }
  return found
}

function split_selectors(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let at = 0; at < list.length; at++) {
    const char = list[at]
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) {
      parts.push(list.slice(from, at).trim())
      from = at + 1
    }
  }
  parts.push(list.slice(from).trim())
  return parts
}

const button_classes = new Set(
  sources.flatMap(({ text }) =>
    [...tags(text, 'Button'), ...tags(text, 'ButtonLink')].flatMap(({ classes }) => classes),
  ),
)

function subject(selector: string): string {
  const parts = selector
    .replace(/\([^)]*\)/g, (inner) => inner.replace(/[\s>+~]/g, ''))
    .split(/\s*[\s>+~]\s*/)
  return parts.at(-1)!
}

const shape = new Set([
  ...['height', 'min-height', 'max-height'],
  ...['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  ...['padding-inline', 'padding-block', 'border', 'border-radius', 'corner-shape'],
  ...['font', 'font-weight', 'line-height', 'text-decoration', 'box-shadow'],
])
const resting = new Set(['background', 'background-color', 'color'])

test('only buttons.css gives a button its size, shape, type or resting colour', () => {
  const wrong = sheets.flatMap(({ name, text }) =>
    declarations(name, text).filter(({ selector, property, value }) => {
      const styled = subject(selector)
      if (styled.includes('::')) return false
      const classes = [...styled.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!)
      const within = [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!)
      if (within.some((name) => apart.has(name))) return false
      const any = /^(button|\.button)\b/.test(styled) && selector !== 'button'
      if (!any && !classes.some((name) => button_classes.has(name))) return false
      if (shape.has(property)) return true
      if (/^(min-|max-)?width$/.test(property)) return !/%|auto|fit-content|^0$/.test(value)
      const state = /\[|:(?!not\b|is\b|where\b)[a-z-]+/.test(styled.replace(/::[a-z-]+/g, ''))
      return resting.has(property) && !state
    }),
  )
  expect(
    wrong.map((each) => `${each.sheet} ${each.selector} { ${each.property}: ${each.value} }`),
  ).toEqual([])
})

test('every size of a button comes from the control', () => {
  const sizes = declarations('buttons.css', buttons_css).filter(
    ({ selector, property }) =>
      ['width', 'height', 'min-width', 'min-height'].includes(property) &&
      !selector.startsWith('.button__switch'),
  )
  expect(sizes.length).toBeGreaterThan(0)
  const allowed = /^(var\(--(control|disc|stone|mark|row)\)|100%)$/
  const wrong = sizes.filter(({ value }) => !allowed.test(value))
  expect(wrong).toEqual([])
  const root = readFileSync(join(dir, 'styles.css'), 'utf8')
  expect(root).toMatch(/--control: 44px;/)
  expect(root).toMatch(/--disc: calc\(var\(--control\) - 4px\);/)
  expect(root).toMatch(/--stone: calc\(var\(--control\) - 8px\);/)
  expect(root).toMatch(/--mark: calc\(var\(--control\) - 16px\);/)
  expect(root).toMatch(/--row: calc\(var\(--control\) \+ 4px\);/)
})

test('a word is green to do, grey to leave, rose where it cannot be undone; one switch', () => {
  const kinds = ['main', 'action', 'quiet', 'danger', 'pill', 'pill-quiet']
  const marks = ['stop', 'stop-edged', 'play-edged', 'row']
  for (const kind of [...kinds, 'icon', 'disc', 'close', 'send', ...marks]) {
    expect(buttons_css, kind).toContain(`[data-kind='${kind}']`)
  }
  const all = sheets.flatMap(({ name, text }) => declarations(name, text))
  const last = all.filter(
    ({ selector, property }) => /button:last-child/.test(selector) && resting.has(property),
  )
  expect(last).toEqual([])
  const switches = all.filter(({ selector }) => /switch__track|settings__switch/.test(selector))
  expect(switches).toEqual([])
})

test('a panel ending in words pads 24 at its sides', () => {
  const panels = ['.rail__confirm', '.chat__sheet', '.chat__question']
  for (const panel of panels) {
    const rule = sheets
      .flatMap(({ text }) => [...text.matchAll(new RegExp(`\\n\\${panel} \\{[^}]*\\}`, 'g'))])
      .map((found) => found[0])
      .find((found) => found.includes('padding:'))
    const padding = rule?.match(/padding: ([^;]+);/)?.[1]?.split(' ')
    expect({ panel, side: padding?.[1] ?? padding?.[0] }).toEqual({ panel, side: '24px' })
  }
})

function px_length(text: string, win: any): number | null {
  const value = String(text).trim()
  if (value === '' || value === 'auto' || value === 'none') return null
  if (/^-?[\d.]+px$/.test(value)) return Number(value.slice(0, -2))
  const variable = /^var\((--[\w-]+)\)$/.exec(value)
  if (variable === null) return null
  const root = win.getComputedStyle(win.document.documentElement)
  return px_length(root.getPropertyValue(variable[1]), win)
}

function declarations_of(rule: any): Map<string, string> {
  const found = new Map<string, string>()
  for (const chunk of String(rule.style?.cssText ?? '').split(';')) {
    const colon = chunk.indexOf(':')
    if (colon < 0) continue
    found.set(chunk.slice(0, colon).trim(), chunk.slice(colon + 1).trim())
  }
  return found
}

function ring_reach(decls: Map<string, string>, own: number, win: any): number {
  if (decls.get('position') !== 'absolute') return own
  if (decls.get('display') === 'none' || decls.get('visibility') === 'hidden') return own
  if (decls.get('pointer-events') === 'none') return own
  const content = decls.get('content')
  if (content === undefined || content === 'none' || content === 'normal') return own
  const inset = decls.get('inset')
  const parts = inset === undefined ? [] : inset.trim().split(/\s+/)
  const four = parts.length === 1 ? [parts[0], parts[0], parts[0], parts[0]]
    : parts.length === 2 ? [parts[0], parts[1], parts[0], parts[1]] : parts
  const top = px_length(four[0] ?? decls.get('top') ?? '', win)
  const bottom = px_length(four[2] ?? decls.get('bottom') ?? '', win)
  const above = top === null ? 0 : Math.max(0, -top)
  const below = bottom === null ? 0 : Math.max(0, -bottom)
  return Math.max(own, own + above + below)
}

function target_height(button: Element, win: any): number {
  const style = win.getComputedStyle(button)
  const own = Math.max(px_length(style.height, win) ?? 0, px_length(style.minHeight, win) ?? 0)
  let reach = own
  const visit = (rule: any) => {
    if (typeof rule.selectorText === 'string') {
      for (const selector of split_selectors(rule.selectorText)) {
        const one = selector.trim()
        if (!one.endsWith('::after')) continue
        if (!button.matches(one.slice(0, -7).trim())) continue
        reach = Math.max(reach, ring_reach(declarations_of(rule), own, win))
      }
      return
    }
    if (rule.cssRules === undefined) return
    if (
      rule.constructor?.name === 'CSSMediaRule' &&
      !win.matchMedia(rule.conditionText ?? rule.media?.mediaText ?? '').matches
    ) return
    for (const child of rule.cssRules) visit(child)
  }
  for (const sheet of [...win.document.styleSheets] as any[]) {
    if (sheet.cssRules === undefined) continue
    for (const rule of sheet.cssRules) visit(rule)
  }
  return reach
}

test('the views pill reaches the 44 point finger target on an upright phone', async () => {
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Window } = await import('happy-dom')
  const { TitleSlotContext } = await import('./title_slot')
  const { SwitchPlaced } = await import('./view_switch')
  const win = new Window({ width: 393, height: 659, url: 'http://127.0.0.1/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    Event: win.Event, KeyboardEvent: win.KeyboardEvent, PointerEvent: win.PointerEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => (run(), 0),
    cancelAnimationFrame: () => {},
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const doc = win.document
  for (const name of ['type.css', 'buttons.css', 'styles.css']) {
    const tag = doc.createElement('style')
    tag.textContent = readFileSync(join(dir, name), 'utf8').replace(/^@import .*$/gm, '')
    doc.head.appendChild(tag)
  }
  const shell = doc.createElement('div')
  shell.className = 'shell'
  shell.innerHTML = '<div class="headline"><div class="headline__slot"></div></div>'
  doc.body.appendChild(shell)
  const slot = shell.querySelector('.headline__slot') as unknown as HTMLElement
  const choice = {
    controls: [{
      id: 'topic',
      kind: 'choice',
      label: 'View',
      options: [
        { value: 'full', label: 'Full Vision' },
        { value: 'flow', label: 'Sign-up flow' },
      ],
    }],
    state: { topic: 'full' },
    choose: () => true,
  }
  const host = doc.body.appendChild(doc.createElement('div'))
  const root = createRoot(host as unknown as Element)
  try {
    await act(async () => {
      root.render(
        createElement(TitleSlotContext.Provider, { value: slot },
          createElement(SwitchPlaced, { editor: {} as never, choice: choice as never })),
      )
    })
    const button = slot.querySelector('button')
    expect(button).not.toBeNull()
    expect(target_height(button as unknown as Element, win)).toBeGreaterThanOrEqual(44)
  } finally {
    await act(async () => root.unmount())
    for (const [key, prior] of [...saved].reverse()) {
      if (prior !== undefined) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
})
