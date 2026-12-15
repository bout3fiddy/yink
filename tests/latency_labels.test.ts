// Force one hidden shape per turn. Counting calls per second would depend on the host,
// while identity, style changes and disconnection between turns must hold at every speed.
import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import type { TLShapeId } from 'tldraw'
import * as views from '../src/client/views_measure'
import { transformed } from './latency_transform'

const code = transformed('editor/managers/TextManager/TextManager', 'labels-kept')
const start = code.indexOf('  measurementLabels =')
const end = code.indexOf('  /**', start)
const methods = code.slice(start, end)
type Options = { width: number; otherStyles?: object }

function fixture() {
  const built: string[] = []
  const measured: string[] = []
  const attached = new Set<object>()
  let width = 0
  const editor = {
    getContainer: () => ({ appendChild: (node: object) => attached.add(node) }),
  }
  function create() {
    return {
      set innerHTML(html: string) { built.push(html) },
      getBoundingClientRect() {
        expect(attached.has(this)).toBe(true)
        measured.push('read')
        return { width: ++width, height: 10 }
      },
      remove() { attached.delete(this) },
    }
  }
  const manager = runInNewContext('new class { ' + methods + ' }', { ...views, queueMicrotask })
  Object.assign(manager, {
    editor,
    createMeasurementEl: create,
    getMeasureStyles: (opts: Options) => opts,
    setElementStyles: () => () => {},
    elm: create(),
  })
  attached.add(manager.elm)
  const read = (html: string, width = 42) => manager.measureHtml(html, { width }).w as number
  return { editor, read, built, measured, attached }
}

function schedule(editor: object, count: number, measure: (index: number) => void) {
  const ids = Array.from({ length: count }, (_, i) => ('shape:' + i) as TLShapeId)
  const queued: (() => void)[] = []
  let now = 0
  let next = 0
  Object.assign(editor, {
    getCurrentPageShapeIds: () => new Set(ids),
    getShapePageBounds: () => {
      measure(next++)
      now += 10
    },
  })
  const stop = views.views_measure(editor as Parameters<typeof views.views_measure>[0], {
    now_ms: () => now,
    later: (run) => {
      queued.push(run)
      return () => { queued.length = 0 }
    },
  })
  return { queued, stop }
}

test('even a view measured one shape per turn reuses markup and reads live geometry', async () => {
  const { editor, read, built, measured, attached } = fixture()
  const { queued } = schedule(editor, 342, (i) => expect(read('Crane')).toBe(i + 1))
  while (queued.length) {
    queued.shift()!()
    await Promise.resolve()
    expect(attached.size).toBe(1)
  }
  expect(measured).toHaveLength(342)
  expect(built).toHaveLength(1)
  read('Crane')
  expect(built).toHaveLength(2)
})

test('reuse is limited to the same words, style, editor and view pass', async () => {
  const a = fixture()
  const b = fixture()
  const { queued, stop } = schedule(a.editor, 5, (i) => {
    a.read('one', i % 2)
    a.read('two')
    b.read('two')
  })
  for (let i = 0; i < 4; i++) {
    queued.shift()!()
    await Promise.resolve()
  }
  stop()
  expect(queued).toHaveLength(0)
  expect(a.built).toEqual(['one', 'two', 'one'])
  expect(b.built).toEqual(['two', 'two', 'two', 'two'])
  schedule(a.editor, 1, () => a.read('two')).queued.shift()!()
  expect(a.built).toHaveLength(4)
})

test('a long view keeps only eight distinct labels across turns', async () => {
  const { editor, read, built } = fixture()
  const { queued } = schedule(editor, 24, (i) => read('label' + (i % 12)))
  while (queued.length) {
    queued.shift()!()
    await Promise.resolve()
  }
  expect(built).toHaveLength(12 + 4)
})

test('a failed bounds read releases the pass and all its detached labels', async () => {
  const { editor, read } = fixture()
  let labels: ReturnType<typeof views.view_labels>
  const { queued } = schedule(editor, 2, () => {
    read('one')
    labels = views.view_labels(editor)
    expect(labels?.size).toBe(1)
    throw new Error('shape disappeared')
  })
  expect(() => queued.shift()!()).toThrow('shape disappeared')
  await Promise.resolve()
  expect(views.view_labels(editor)).toBeUndefined()
  expect(labels?.size).toBe(0)
  expect(queued).toHaveLength(0)
})
