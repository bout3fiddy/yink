import { expect, test } from 'bun:test'
import { answer_leads } from './answer_places'

const drawn = (type: string, props: object) => {
  const spec = JSON.stringify({ root: 'a', elements: { a: { type, props } } })
  return `Done.\n\n\`\`\`visual\n${spec}\n\`\`\``
}

test('an answer leads to the canvas by a link, a pinned comment or a part of a place', () => {
  expect(answer_leads('See [the plan](shape:a).')).toBe(true)
  expect(answer_leads('Done.\n\nComments on shapes:\n1. [shape:a] The plan')).toBe(true)
  for (const type of ['Button', 'Picture', 'Drawing']) {
    expect(answer_leads(drawn(type, { of: 'shape:a' }))).toBe(true)
  }
})

test('an answer that only speaks of shapes leads nowhere', () => {
  for (const text of ['', 'Done.', 'I drew shape:a.', drawn('Button', { of: 'shape:' })]) {
    expect(answer_leads(text)).toBe(false)
  }
  expect(answer_leads(drawn('Text', { text: 'shape:a' }))).toBe(false)
  expect(answer_leads('```visual\n{"shape:a"\n```')).toBe(false)
})
