import { expect, test } from 'bun:test'
import { line_fixture } from './direct_line_fixture'

test('a direct line stays open when the wall clock steps forward', () => {
  const date_now = Date.now
  let wall = 0
  Date.now = () => wall
  try {
    const fixture = line_fixture(() => Date.now())
    wall += 120_000
    fixture.line.probe(30)
    expect(fixture.line.ended).toBe(false)
    wall += 60_000
    fixture.line.ping()
    expect(fixture.line.ended).toBe(false)
    fixture.line.end()
  } finally {
    Date.now = date_now
  }
})
