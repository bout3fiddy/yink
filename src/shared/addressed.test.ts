import { expect, test } from 'bun:test'
import { address_matches, address_set, addressed_to } from './addressed'

const names = ['Agent', 'acme', 'acme usd', 'FastBridge']

test('a message names an agent only at its start, whole, in any case', () => {
  expect(addressed_to('@fastbridge why two hops?', names)).toBe('FastBridge')
  expect(addressed_to('  @ACME, check this', names)).toBe('acme')
  expect(addressed_to('@acme usd settle', names)).toBe('acme usd')
  expect(addressed_to('@acme', names)).toBe('acme')

  for (const text of ['ask @acme', '@acmeish', '@nobody hi', 'acme', '', undefined, '@']) {
    expect(addressed_to(text, names)).toBeNull()
  }

  expect(addressed_to('@acme hi', [])).toBeNull()
})

test('typing after @ narrows the names until one is written out', () => {
  expect(address_matches('@', names)).toEqual(names)
  expect(address_matches('@a', names)).toEqual(['Agent', 'acme', 'acme usd'])
  expect(address_matches('@fa', names)).toEqual(['FastBridge'])
  expect(address_matches('@acme ', names)).toEqual([])
  expect(address_matches('@zz', names)).toEqual([])
  expect(address_matches('hello @a', names)).toEqual([])
})

test('choosing a name addresses the message and keeps its words', () => {
  expect(address_set('why two hops?', names, 'FastBridge')).toBe('@FastBridge why two hops?')
  expect(address_set('@acme why?', names, 'FastBridge')).toBe('@FastBridge why?')
  expect(address_set('@fa', names, 'FastBridge')).toBe('@FastBridge ')
  expect(address_set('@', names, 'acme')).toBe('@acme ')
  expect(address_set('@acme usd why?', names, null)).toBe('why?')
  expect(address_set('plain', names, null)).toBe('plain')
})

test('a Unicode agent name is matched whole, never as a shorter name', () => {
  const unicode = ['İ', 'İstanbul']
  expect(addressed_to('@İstanbul please review', unicode)).toBe('İstanbul')
  expect(addressed_to('@İ please review', unicode)).toBe('İ')
  expect(addressed_to('@İstan', unicode)).toBeNull()
  expect(address_matches('@İstan', unicode)).toEqual(['İstanbul'])
  expect(address_set('@İstanbul why?', unicode, 'İ')).toBe('@İ why?')
  expect(addressed_to('@İx please', ['I'])).toBeNull()
})

test('choosing a name keeps the message addressed to it when another shares its prefix', () => {
  const shared = ['Birch', 'Birch 2', 'Birch 2 3']
  expect(addressed_to(address_set('2 things', shared, 'Birch'), shared)).toBe('Birch')
  expect(addressed_to(address_set('3 things', shared, 'Birch 2'), shared)).toBe('Birch 2')
  expect(addressed_to(address_set('fix it', shared, 'Birch'), shared)).toBe('Birch')
  expect(address_set('fix it', shared, null)).toBe('fix it')
})

test('a member is named by its own spelling when another differs only in case', () => {
  const variants = ['Agent', 'Member', 'AB', 'aB']
  expect(addressed_to('@aB draw it', variants)).toBe('aB')
  expect(addressed_to('@AB draw it', variants)).toBe('AB')
  expect(address_set('draw it', variants, 'aB')).toBe('@aB draw it')
  expect(address_set('@AB draw it', variants, 'aB')).toBe('@aB draw it')
  expect(address_set('@aB draw it', variants, 'AB')).toBe('@AB draw it')
  expect(address_set('@ab draw it', variants, 'aB')).toBe('@aB draw it')

  const prefixed = ['acme', 'ACME USD']
  expect(addressed_to('@acme usd settle the two hops', prefixed)).toBe('ACME USD')
  expect(addressed_to('@acme settle the two hops', prefixed)).toBe('acme')

  const dotted = ['İ', 'i\u0307']
  expect(addressed_to('@İ draw it', dotted)).toBe('İ')
  expect(addressed_to('@i\u0307 draw it', dotted)).toBe('i\u0307')
})
