import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const tools = path.resolve(import.meta.dir, '../../tools')
const run_by_uv = '#!/usr/bin/env -S uv run --script'
const package_list =
  /^# \/\/\/ script\n(?:# .*\n)*# dependencies = \[(?:\n# )? *".+\n(?:#.*\n)*?# \/\/\/$/mu

test('every voice tool that uv runs still names the packages it needs', () => {
  const run = fs.readdirSync(tools)
    .filter((name) => name.endsWith('.py'))
    .map((name) => ({ name, text: fs.readFileSync(path.join(tools, name), 'utf8') }))
    .filter(({ text }) => text.startsWith(run_by_uv))

  expect(run.map(({ name }) => name).sort()).toEqual(['auto_send.py', 'hear.py'])
  expect(run.filter(({ text }) => !package_list.test(text)).map(({ name }) => name)).toEqual([])
})
