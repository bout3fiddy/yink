import { expect, test } from 'bun:test'
import { KeptWords, type Kept } from './kept_words'

test('a blur during an autosave bases the newest prompt on the acknowledged words', async () => {
  const words = new KeptWords('first')
  const seen: Kept[] = []
  const pending = Promise.withResolvers<string | null>()
  const posted: [string, string][] = []
  const keep = async (text: string, base: string) => {
    posted.push([text, base])
    if (posted.length === 1) return pending.promise
    return null
  }
  const save = () => words.save(keep, state => seen.push(state))
  words.latest = 'second'
  const first = save()
  words.latest = 'latest'
  await save()
  await save()
  expect(posted).toEqual([['second', 'first']])
  pending.resolve(null)
  await first
  expect(posted).toEqual([['second', 'first'], ['latest', 'second']])
  expect(words.saved).toBe('latest')
  expect(seen.map(state => state.phase)).toEqual(['writing', 'writing', 'saved'])
})

test('a superseded save cannot mark the newest text saved or change a refused base', async () => {
  const words = new KeptWords('first')
  const seen: Kept[] = []
  const show = (state: Kept) => seen.push(state)
  words.latest = 'sending'
  const request = words.save(async () => null, show)
  words.latest = 'new'
  await request
  expect(seen.at(-1)?.phase).toBe('typed')
  await words.save(async () => 'another writer', show)
  expect(seen.at(-1)).toEqual({ phase: 'refused', message: 'another writer' })
  expect(words.saved).toBe('sending')
  words.latest = 'sending'
  await words.save(async () => { throw new Error('already saved') }, show)
  expect(seen.at(-1)?.phase).toBe('saved')
})

test('a queued retry posts again when the answer is refused', async () => {
  const words = new KeptWords('first')
  const seen: Kept[] = []
  const show = (state: Kept) => seen.push(state)
  const held = Promise.withResolvers<string | null>()
  const posted: string[] = []
  const keep = async (text: string) => {
    posted.push(text)
    return posted.length === 1 ? held.promise : null
  }
  words.latest = 'typed'
  const first = words.save(keep, show)
  void words.save(keep, show)
  held.resolve('no')
  await first
  expect(posted).toEqual(['typed', 'typed'])
  expect(words.saved).toBe('typed')
  expect(seen.at(-1)?.phase).toBe('saved')
})
