import { expect, test } from 'bun:test'
import { live_compile, compile_error } from './live_compile'
import { live_source_bytes_max } from './live_frame'

test('compile a Paper expression or a complete TSX file without fetching dependencies', () => {
  const paper = live_compile('<div style={{ color: "var(--green)" }}>Join</div>')
  expect(paper).toContain('React.createElement')
  expect(paper).toContain('var(--green)')
  const source = [
    "import React, { useState } from 'react'",
    'export default function Form({ data }: { data: { name: string } }) {',
    '  const [name, setName] = useState<string>(data.name)',
    '  return <input value={name} onChange={e => setName(e.target.value)} />',
    '}',
  ]
  const code = live_compile(source.join('\n'))
  expect(code).toContain("require('react')")
  expect(code).toContain('createElement')
  expect(code).not.toContain('name: string')
  expect(code.split('\n')[3]).toContain('input')
})

test('loads only the bundled React and names the line of a bad import', () => {
  for (const load of [
    "import * as fs from 'node:fs'",
    "export { x } from './another'",
    "require(name)",
    "require('react-dom')",
    "import('react')",
    "import('https://example.com')",
  ]) {
    expect(() => live_compile('// file\n' + load)).toThrow('Line 2')
  }
  expect(live_compile(`<span>{"import('x')"}</span>`)).toContain("import('x')")
})

test('bad syntax has a line number in the component source', () => {
  let message = ''
  try {
    live_compile('export default function A() {\n  const = 1\n}')
  } catch (error) {
    message = compile_error(error)
  }
  expect(message).toStartWith('Line 2')
})

test('limits count source bytes and bound generated code', () => {
  const source = '//' + 'é'.repeat((live_source_bytes_max - 2) / 2)
  expect(live_compile(source)).toContain('é')
  expect(() => live_compile(source + '.')).toThrow('128 KiB')
  const large = 'export default () => <>' + '<b/>'.repeat(14000) + '</>'
  expect(() => live_compile(large)).toThrow('256 KiB')
})

test('add a turn budget to nested, unbraced and empty loops without touching strings', () => {
  const code = live_compile([
    "const hint='while(true)'",
    'for (let i=0;i<3;i++) while (false);',
    'for (const x of []) {}',
    'do {} while (false)',
    'for (const key in {}) {}',
  ].join('\n'))
  expect(code.match(/__yink_loop_tick__\(\d+\)/g)).toHaveLength(5)
  expect(code).toContain("'while(true)'")
})
