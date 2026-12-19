import { expect, test } from 'bun:test'
import {
  answer_pinned,
  answer_titled,
  draft_untitled,
  status_focus,
  status_focused,
  title_length_max,
} from './agent_marks'
import { comments_text } from './shape_comments'

const comments = [
  { ids: ['shape:a', 'shape:b'], text: 'These overlap' },
  { ids: ['shape:c'], text: 'Too small to read' },
]

test('an answer pins the comments it ends with, after any other words', () => {
  const block = comments_text(comments)
  expect(answer_pinned(block)).toEqual({ lead: '', comments })
  expect(answer_pinned(`Two things.\n\nMore.\n\n${block}`)).toEqual({
    lead: 'Two things.\n\nMore.',
    comments,
  })

  // Anything else is words: a block not at the end, not after an empty line, or not exact.
  for (const text of [
    'Two things.',
    `${block}\n\nAfterwards.`,
    `Two things.\n${block}`,
    `\n\n${block}`,
    `Two things.\n\n${block}\n`,
    `Two things.\n\nComments on shapes:\n1. [circle] No such name`,
    `Two things.\n\nComments on shapes:\n2. [shape:a] Wrong number`,
  ]) {
    expect(answer_pinned(text)).toBeNull()
  }
})

test('a status line names the shapes being worked on at its end, or none', () => {
  expect(status_focus('Redrawing the header [shape:a shape:b]')).toEqual({
    text: 'Redrawing the header',
    ids: ['shape:a', 'shape:b'],
  })
  expect(status_focus('[shape:a]')).toEqual({ text: '', ids: ['shape:a'] })

  for (const status of [
    'Redrawing the header',
    'Reading [shape:a] now',
    'Reading [circle]',
    'Reading [shape:a shape:a]',
    'Reading [shape:a  shape:b]',
    `Reading [${Array.from({ length: 17 }, (_, n) => `shape:s${n}`).join(' ')}]`,
  ]) {
    expect(status_focus(status)).toEqual({ text: status, ids: [] })
  }
})

test('a status line is written to be read back the same, or refused', () => {
  expect(status_focused(' Redrawing ', ['shape:a'])).toBe('Redrawing [shape:a]')
  expect(status_focused('', ['shape:a', 'shape:b'])).toBe('[shape:a shape:b]')
  expect(status_focused('Reading', ['circle'])).toBeNull()
  expect(status_focused('Reading', ['shape:a', 'shape:a'])).toBeNull()
  expect(status_focused('x'.repeat(280), ['shape:a'])).toBeNull()
  expect(status_focused('Reading [shape:z]', ['shape:a'])).toBe('Reading [shape:z] [shape:a]')
})

test('an answer names what was asked on its first line, and is read without it', () => {
  expect(answer_titled('Title: Home work tracker\n\nBuilt it.')).toEqual({
    title: 'Home work tracker',
    body: 'Built it.',
  })
  expect(answer_titled('\nTitle:   Spaced out  \nDone.')).toEqual({
    title: 'Spaced out',
    body: 'Done.',
  })

  // With comments pinned at the end, they stay the answer's own.
  const block = comments_text(comments)
  const pinned = answer_titled(`Title: Fix overlaps\n\nMoved them.\n\n${block}`)
  expect(pinned.title).toBe('Fix overlaps')
  expect(answer_pinned(pinned.body)).toEqual({ lead: 'Moved them.', comments })

  // Anything else is words, kept whole: no title, a title alone, one too long, one not first,
  // or one carrying control, bidi, tag, or lone surrogate marks.
  const long = `Title: ${'w'.repeat(title_length_max + 1)}\nDone.`

  for (const text of [
    'Built it.',
    'Title: Only this',
    'Title:\nDone.',
    long,
    'Hi\nTitle: X',
    'Title: Safe safe\u202eevil\u202c Done\n\nFinished.',
    'Title: Safe\u061cevil\n\nFinished.',
    'Title: Safe\u200eevil\n\nFinished.',
    'Title: Safe\u200fevil\n\nFinished.',
    'Title: Safe\u2066evil\n\nFinished.',
    'Title: Safe\u{e0041}evil\n\nFinished.',
    'Title: Safe\u2028evil\n\nFinished.',
    'Title: Safe\x85evil\n\nFinished.',
    'Title: Safe\tevil\n\nFinished.',
    'Title: Safe\ud800evil\n\nFinished.',
  ]) {
    expect(answer_titled(text)).toEqual({ title: null, body: text })
  }

  expect(answer_titled('Title: Home \u{1f469}\u200d\u{1f4bb}\n\nDone.')).toEqual({
    title: 'Home \u{1f469}\u200d\u{1f4bb}',
    body: 'Done.',
  })
})

test('an answer being written shows no title line, even one not yet ended', () => {
  expect(draft_untitled('Title: Home wo')).toBe('')
  expect(draft_untitled('Title: Home work tracker\n\nBuilt')).toBe('Built')
  expect(draft_untitled('Built it')).toBe('Built it')
  expect(draft_untitled('Title: Safe\u202eevil')).toBe('Title: Safe\u202eevil')
  expect(draft_untitled('Title: Safe\u202eevil\n\nDone.')).toBe('Title: Safe\u202eevil\n\nDone.')

  // A first line too long to be a title is the answer's own.
  const long = `Title: ${'w'.repeat(title_length_max + 1)}`
  expect(draft_untitled(long)).toBe(long)
  expect(draft_untitled(`${long}\nMore`)).toBe(`${long}\nMore`)
})

test('an answer that links its places in its sentences pins them, numbered as they come', () => {
  const text = [
    'Keep it light: [Pencil always draws](shape:b shape:a), and a finger taps.',
    'The [Confirm bar](shape:c) stays quiet; [Pencil always draws](shape:a shape:b) again.',
    'The handler is [here](shape:d @144), and [this](shape:x @3 ) is no place.',
  ].join('\n\n')
  const pinned = answer_pinned(text)

  expect(pinned).toEqual({
    lead: text,
    inline: true,
    comments: [
      { ids: ['shape:a', 'shape:b'], text: 'Pencil always draws' },
      { ids: ['shape:c'], text: 'Confirm bar' },
      { ids: ['shape:d'], text: 'here', line: 144 },
    ],
  })
  // A list at the foot is still read as it always was, and wins.
  const listed = `${text}\n\n${comments_text(comments)}`
  expect(answer_pinned(listed)?.inline).toBeUndefined()
  expect(answer_pinned('Plain [words](https://example.com) only.')).toBeNull()
  expect(answer_pinned('A line on two shapes: [no](shape:a shape:b @3).')).toBeNull()
})
