import { expect, test } from 'bun:test'
import { PageRecordType, toRichText, type Editor } from 'tldraw'
import { label_batches, labels_batch_max } from './board_block'

const page = PageRecordType.createId('page')
function labels(count: number, kind: string, short: number) {
  const ids = Array.from({ length: count }, (_, n) => n)
  const editor = {
    getSortedChildIdsForParent: () => ids,
    getShape: (id: number) => {
      const other = id >= short
      const type = other && kind === 'card' ? 'geo' : 'text'
      const text = other && kind === 'long' ? 'word '.repeat(60) : 'word ' + id
      return { id, type, props: { richText: toRichText(text) } }
    },
    isShapeHidden: ({ id }: { id: number }) => id >= short && kind === 'hidden',
  }
  return label_batches(editor as unknown as Editor, page).short
}

test('small pages stay native and dense short labels share one bounded batch', () => {
  expect(labels(199, '', 199)).toHaveLength(0)
  expect(labels(720, '', 720)).toHaveLength(720)
  expect(labels(2000, '', 2000)).toHaveLength(2000)
  expect(labels(5000, '', 5000)).toHaveLength(labels_batch_max)
})

for (const kind of ['card', 'long', 'hidden']) {
  test('a minority of short labels among ' + kind + ' shapes stays native', () => {
    expect(labels(1000, kind, 120)).toHaveLength(0)
    expect(labels(720, kind, 350)).toHaveLength(0)
    expect(labels(720, kind, 700)).toHaveLength(700)
  })
}

test('prepare long captions and card labels together only within a bounded mixed page', () => {
  const count = 1000
  const ids = Array.from({ length: count }, (_, n) => n)
  const editor = {
    getSortedChildIdsForParent: () => ids,
    getShape: (id: number) => ({
      id,
      type: id % 2 ? 'geo' : 'text',
      props: { richText: toRichText('word '.repeat(id % 2 ? 3 : 55)) },
    }),
    isShapeHidden: ({ id }: { id: number }) => id === 10,
  }
  const picked = label_batches(editor as unknown as Editor, page).mixed
  expect(picked).toHaveLength(999)
  expect(new Set(picked.map((one) => one.type))).toEqual(new Set(['text', 'geo']))
  expect(label_batches({
    ...editor, getSortedChildIdsForParent: () => ids.slice(0, 100),
  } as unknown as Editor, page).mixed).toEqual([])
})

test('the shape and text budgets bound mixed preparation independently', () => {
  function prepare(count: number, length: number) {
    const ids = Array.from({ length: count }, (_, n) => n)
    const richText = toRichText('w'.repeat(length))
    const editor = {
      getSortedChildIdsForParent: () => ids,
      getShape: (id: number) => ({
        id, type: id % 2 ? 'geo' : 'text', props: { richText },
      }),
      isShapeHidden: () => false,
    }
    return label_batches(editor as unknown as Editor, page).mixed.length
  }
  expect(prepare(1858, 48)).toBe(1858)
  expect(prepare(labels_batch_max, 16)).toBe(labels_batch_max)
  expect(prepare(labels_batch_max + 1, 16)).toBe(0)
  expect(prepare(1024, 256)).toBe(1024)
  expect(prepare(1024, 257)).toBe(0)
  expect(prepare(256, 768)).toBe(256)
  expect(prepare(256, 769)).toBe(0)
})

test('preparing any label leaves marked and unknown rich text to its own shape', () => {
  const unknown = [
    { type: 'future', content: [{ type: 'text', text: 'one' }] },
    { type: 'paragraph', content: [{ type: 'future', text: 'two' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'three', marks: [{ type: 'bold' }] }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'four', attrs: { here: 1 } }] },
  ]
  for (const kind of ['text', 'geo']) {
    const ids = Array.from({ length: 720 }, (_, index) => index)
    const editor = {
      getSortedChildIdsForParent: () => ids,
      getShape: (id: number) => ({
        id, type: kind,
        props: {
          richText: unknown[id] ? { type: 'doc', content: [unknown[id]] } : toRichText('word'),
        },
      }),
      isShapeHidden: () => false,
    } as unknown as Editor
    const { short, mixed } = label_batches(editor, page)
    const labels = kind === 'text' ? short : mixed
    expect(labels).toHaveLength(720 - unknown.length)
  }
})
