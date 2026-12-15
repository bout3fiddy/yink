import { expect, test } from 'bun:test'
import { SavedOpenings, Resume } from './sync_resume'
import { resume_opening } from '../server/sync_resume'

const start = { type: 'connect', connectRequestId: 'yink-open', hydrationType: 'wipe_all' }
const page = { type: 'custom', data: { part: 0, diff: { a: ['put', { id: 'a' }] } } }
const drawing = [
  JSON.stringify({ ...start, parts: 1, diff: { title: 'Board' } }),
  JSON.stringify(page),
]
const messages = (text: string[]) => text.map((raw) => JSON.parse(raw))
function open(saved: SavedOpenings, key: string, wire = drawing) {
  const visit = new Resume(saved, key)
  const replies: object[] = []
  const frames = resume_opening(wire, visit.token)
  for (const msg of messages(frames)) {
    expect(visit.receive(msg, (value) => replies.push(value))).toBe(true)
  }
  return { visit, replies, frames }
}

test('return waits for authorization and restores immutable, applied records in order', () => {
  const saved = new SavedOpenings()
  const first = open(saved, 'a')
  expect(first.replies).toEqual(messages(drawing))
  expect(new Resume(saved, 'a').token).toBe('new')
  first.visit.confirm()
  Object.assign(first.replies[0]!, { diff: {} })
  const next = open(saved, 'a')
  expect(next.frames.length).toBe(1)
  expect(next.replies).toEqual(messages(drawing))
  expect(open(saved, 'b').frames.length).toBe(2)
  expect(open(new SavedOpenings(), 'a').frames.length).toBe(2)
  for (const change of [0, 1]) {
    const changed = drawing.map((s, i) => i === change ? s.replace('a', 'z') : s)
    expect(resume_opening(changed, next.visit.token)).toHaveLength(2)
  }
})

test('incomplete visits, wrong receipts and evictions cannot resurrect a drawing', () => {
  const saved = new SavedOpenings()
  const first = open(saved, 'a')
  const visit = new Resume(saved, 'a')
  visit.receive(messages(first.frames)[0], () => {})
  visit.confirm()
  expect(new Resume(saved, 'a').token).toBe('new')
  const bad = { ...start, resumed: 'a'.repeat(64) }
  expect(visit.receive(bad, () => { throw Error('unconfirmed') })).toBe(false)
  first.visit.confirm()
  for (const key of ['b', 'c']) open(saved, key).visit.confirm()
  expect(new Resume(saved, 'a').token).toBe('new')
  saved.clear()
  expect(new Resume(saved, 'c').token).toBe('new')
})

test('after a dropped opening a native reconnect can replace the whole drawing', () => {
  const saved = new SavedOpenings()
  const visit = new Resume(saved, 'a')
  visit.receive(messages(resume_opening(drawing, 'new'))[0], () => {})
  const next = { ...start, connectRequestId: 'native', diff: {} }
  const seen: object[] = []
  expect(visit.receive(next, (msg) => seen.push(msg))).toBe(true)
  expect(seen).toEqual([next])
  visit.confirm()
  expect(new Resume(saved, 'a').token).toBe('new')
})

test('oversize openings keep their exact bytes even at a compression boundary', () => {
  const size = 2 * 1024 * 1024
  const head = JSON.stringify(start)
  const full = head.padEnd(size)
  expect(JSON.parse(resume_opening([full], 'new')[0]!).remember).toBeString()
  const many = [head, ...Array(1024).fill('part')]
  expect(JSON.parse(resume_opening(many, 'new')[0]!).remember).toBeString()
  for (const frames of [[full + ' '], [...many, 'extra'], [full, 'extra']]) {
    expect(resume_opening(frames, 'new') === frames).toBe(true)
  }
})

test('a second receipt cannot replay old batches over a more recent patch', () => {
  const saved = new SavedOpenings()
  open(saved, 'a').visit.confirm()
  const visit = new Resume(saved, 'a')
  const [receipt] = messages(resume_opening(drawing, visit.token))
  const seen: object[] = []
  const tell = (message: object) => seen.push(message)
  const patch = { type: 'patch', diff: { title: 'Edited' } }
  expect(visit.receive(receipt, tell)).toBe(true)
  expect(visit.receive(patch, tell)).toBe(true)
  expect(visit.receive(receipt, tell)).toBe(false)
  expect(seen).toEqual([...messages(drawing), patch])
})
