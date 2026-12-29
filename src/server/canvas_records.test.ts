import { expect, test } from 'bun:test'
import type { TLRecord } from '@tldraw/tlschema'
import { record_schema_problem, record_valid } from './canvas_records'

const geo_props = {
  w: 100, h: 100, geo: 'rectangle', dash: 'draw', growY: 0, flipX: false, flipY: false,
  url: '', scale: 1, color: 'black', labelColor: 'black', fill: 'none', size: 'm',
  font: 'draw', align: 'middle', verticalAlign: 'middle',
}
function shape_with(richText: unknown): TLRecord {
  return {
    id: 'shape:test', typeName: 'shape', type: 'geo', x: 0, y: 0, rotation: 0, index: 'a1',
    parentId: 'page:page', isLocked: false, opacity: 1, meta: {},
    props: { ...geo_props, richText },
  } as TLRecord
}
const bad_link = { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 123 } }] }
const undrawable = [
  { type: 'doc', content: [{ type: 'paragraph', content: [{ a: 1 }] }] },
  { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'quux', text: 'x' }] }] },
  {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'quux' }] }] },
    ],
  },
  { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '' }] }] },
  { type: 'doc', content: [{ type: 'paragraph', content: 'x' }] },
  { type: 'doc', content: [{ type: 'doc', content: [] }] },
  { type: 'doc', content: [{ type: 'paragraph', content: [bad_link] }] },
]
const drawable = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [
        { type: 'text', text: 'plain', marks: [{ type: 'bold' }, { type: 'italic' }] },
        {
          type: 'text', text: ' linked',
          marks: [{ type: 'link', attrs: { href: 'https://x.test' } }],
        },
      ],
    },
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: true },
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'done', marks: [{ type: 'strike' }, { type: 'highlight' }] },
                { type: 'hardBreak' },
              ],
            },
          ],
        },
      ],
    },
  ],
}

// The room's gate must refuse every rich text tldraw's renderer throws on, not only the two
// shapes the report named, and must keep the formatted text tldraw itself writes.
test('a native record keeps only rich text tldraw can draw', () => {
  for (const richText of undrawable) {
    expect(record_schema_problem(shape_with(richText))).not.toBeNull()
    expect(record_valid(shape_with(richText), true)).toBe(false)
  }

  expect(record_schema_problem(shape_with(drawable))).toBeNull()
  expect(record_valid(shape_with(drawable), true)).toBe(true)
})

test('a native record refuses hidden marks in rich text words', () => {
  for (const mark of ['\u061c', '\u202e', '\u2066', '\u{e0041}', '\x07']) {
    const words = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `safe${mark}text` }] }],
    }
    expect(record_schema_problem(shape_with(words))).not.toBeNull()
    expect(record_valid(shape_with(words), true)).toBe(false)
  }
  const linked = {
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: [{
        type: 'text', text: 'Read',
        marks: [{ type: 'link', attrs: { href: 'https://x.test/\u202epath' } }],
      }],
    }],
  }
  expect(record_schema_problem(shape_with(linked))).not.toBeNull()
  expect(record_valid(shape_with(linked), true)).toBe(false)
  const keyed = {
    type: 'doc',
    content: [{
      type: 'paragraph', attrs: { ['\u202edir']: 'ltr' }, content: [{ type: 'text', text: 'Safe' }],
    }],
  }
  expect(record_schema_problem(shape_with(keyed))).not.toBeNull()
  expect(record_valid(shape_with(keyed), true)).toBe(false)
  expect(record_schema_problem(shape_with(drawable))).toBeNull()
  for (const meta of [
    { block: { label: 'delete\u202ethe' } },
    { view_anchor: { id: 'spot', label: 'Spot\u{e0041}' } },
    { note: 'Safe\x07words' },
    { ['\u202enote']: 'hidden' },
  ]) {
    const marked = { ...shape_with(drawable), meta }
    expect(record_schema_problem(marked)).not.toBeNull()
    expect(record_valid(marked, true)).toBe(false)
  }
})
