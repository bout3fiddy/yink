import { expect, test } from 'bun:test'
import { PageRecordType, toRichText, type Editor } from 'tldraw'
import { short_labels } from './board_block'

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
  return short_labels(editor as unknown as Editor, page)
}

test('small pages stay native and dense short labels share one bounded batch', () => {
  expect(labels(199, '', 199)).toHaveLength(0)
  expect(labels(720, '', 720)).toHaveLength(720)
  expect(labels(2000, '', 2000)).toHaveLength(768)
})

for (const kind of ['card', 'long', 'hidden']) {
  test('a minority of short labels among ' + kind + ' shapes stays native', () => {
    expect(labels(1000, kind, 120)).toHaveLength(0)
    expect(labels(720, kind, 350)).toHaveLength(0)
    expect(labels(720, kind, 700)).toHaveLength(700)
  })
}
