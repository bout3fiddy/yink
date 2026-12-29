import { expect, test } from 'bun:test'
import { page_name_clean } from './page_name'

test('a page name refuses hidden controls but keeps spaces and emoji', () => {
  expect(page_name_clean('  Login \n  flow ')).toBe('Login flow')
  expect(page_name_clean('Team 👨‍👩‍👧‍👦')).toBe('Team 👨‍👩‍👧‍👦')

  for (const name of [
    'Plan\u0000red',
    'Plan\u0007red',
    'Plan\u001b[31mred',
    'Plan\u007fred',
    'Plan\u0085red',
    'Plan\u009cred',
  ]) {
    expect(page_name_clean(name)).toBeNull()
  }
})
