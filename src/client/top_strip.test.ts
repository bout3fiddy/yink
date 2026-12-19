// When the pen's top left strip is open, and what folds it.

import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { strip_folds, strip_folds_here, strip_open } from './top_strip'
import { TopStrip } from './top_strip_view'

const roadmap = 'b000000000000001'
const hiring = 'b000000000000002'

test('only the pen folds its row; the stage keeps it as it was', () => {
  expect(strip_folds_here('draw')).toBe(true)
  expect(strip_folds_here('stage')).toBe(false)
})

test('a board opens folded, and the strip is open only on the board it was opened on', () => {
  expect(strip_open(null, roadmap)).toBe(false)
  expect(strip_open(roadmap, roadmap)).toBe(true)
  expect(strip_open(roadmap, hiring)).toBe(false)
  expect(strip_open(roadmap, null)).toBe(false)
})

test('a press on the canvas and Escape fold it; a press elsewhere or on it does not', () => {
  expect(strip_folds('canvas', false)).toBe(true)
  expect(strip_folds('escape', false)).toBe(true)
  expect(strip_folds('strip', false)).toBe(false)
  expect(strip_folds('elsewhere', false)).toBe(false)
})

test('while the views or the pages it opened are open, nothing folds it', () => {
  expect(strip_folds('canvas', true)).toBe(false)
  expect(strip_folds('escape', true)).toBe(false)
})

test('top-strip Home and project links keep the device pairing code in the address', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const code = 'a'.repeat(32)
  const project = { id: '0123456789abcdef', name: 'Launch', created_at_ms: 0, boards: [roadmap] }
  const render = () =>
    renderToStaticMarkup(
      createElement(TopStrip, {
        board: roadmap,
        toggle: { current: null },
        open: true,
        title: 'Notes',
        project,
        rail: 'board-rail',
        onUnfold: () => {},
        onBoards: () => {},
        onPlace: () => {},
      }),
    )

  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { search: `?at=settings&device=${code}` } },
    })
    const paired = render()
    expect(paired).toContain(`href="/draw?device=${code}"`)
    expect(paired).toContain(`href="/draw?at=project-${project.id}&amp;device=${code}"`)

    Reflect.deleteProperty(globalThis, 'window')
    const bare = render()
    expect(bare).toContain('href="/draw"')
    expect(bare).toContain(`href="/draw?at=project-${project.id}"`)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
