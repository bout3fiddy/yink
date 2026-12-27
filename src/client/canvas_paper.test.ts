import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { canvas_paper, canvas_paper_choose, canvas_paper_install } from './canvas_paper'

const names = ['localStorage', 'window'] as const
const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
let kept: Map<string, string>
let refuses: boolean

beforeEach(() => {
  kept = new Map()
  refuses = false
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refuses) throw Error('Storage refuses.')
      kept.set(key, value)
    },
  }
  const values = [localStorage, new EventTarget()]
  names.forEach((name, n) => {
    Object.defineProperty(globalThis, name, { value: values[n], configurable: true })
  })
})

afterEach(() => {
  refuses = false
  canvas_paper_choose('squared')
  names.forEach((name, n) => {
    const own = before[n]
    if (own) Object.defineProperty(globalThis, name, own)
    else Reflect.deleteProperty(globalThis, name)
  })
})

function canvas() {
  const grids: boolean[] = []
  const updateInstanceState = (state: { isGridMode: boolean }) => grids.push(state.isGridMode)
  return { grids, editor: { updateInstanceState } as unknown as Editor }
}

test('paper is squared until plain is chosen, and an open canvas follows until it closes', () => {
  const { grids, editor } = canvas()
  const stop = canvas_paper_install(editor)
  canvas_paper_choose('plain')
  expect(canvas_paper()).toBe('plain')
  stop()
  canvas_paper_choose('squared')
  expect(grids).toEqual([true, false])
})

test('a canvas follows a choice made in another window', () => {
  const { grids, editor } = canvas()
  const stop = canvas_paper_install(editor)
  kept.set('tldraw-sync.canvas-paper', 'plain')
  window.dispatchEvent(new Event('storage'))
  stop()
  expect(grids).toEqual([true, false])
})

test('a choice storage refuses still holds on this page', () => {
  refuses = true
  canvas_paper_choose('plain')
  expect(canvas_paper()).toBe('plain')
})
