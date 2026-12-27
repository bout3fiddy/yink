import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Workflow } from '../shared/workflows'
import { workflow_list } from './workflow_commands'
import type { Options } from './commands'

const original_directory = process.env.BOARD_DATA_DIR
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
  if (original_directory === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = original_directory
})

async function list_with(workflows: readonly Workflow[]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-list-'))
  process.env.BOARD_DATA_DIR = directory
  fs.writeFileSync(path.join(directory, 'whiteboard.key'), 'local-key', { mode: 0o600 })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync',
          pid: process.pid,
          port: Number(url.port),
          protocol: 4,
          session: null,
          draw_url: 'http://127.0.0.1/',
          stage_url: 'http://127.0.0.1/',
          stage_connected: false,
        })
      }
      if (url.pathname === '/api/workflows') {
        return Response.json({ version: 0, cursor: 0, workflows, runs: [] })
      }
      return new Response(null, { status: 404 })
    },
  })
  cleanups.push(() => {
    server.stop(true)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  fs.writeFileSync(
    path.join(directory, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  return await workflow_list({ board: undefined, binding: undefined } as Options)
}

const workflow: Workflow = {
  id: '0123456789abcdef',
  name: 'Tidy the notes',
  board: 'default',
  recipe: 'Sort the notes.',
  schedule: null,
  created_at_ms: 0,
}

test('the list header names one workflow as one workflow and many as many', async () => {
  const one = await list_with([workflow])
  expect(one.kind).toBe('success')
  if (one.kind === 'success') expect(one.human.split('\n')[0]).toBe('1 workflow:')
  const many = await list_with([workflow, { ...workflow, id: 'fedcba9876543210' }])
  expect(many.kind).toBe('success')
  if (many.kind === 'success') expect(many.human.split('\n')[0]).toBe('2 workflows:')
  const none = await list_with([])
  expect(none.kind).toBe('success')
  if (none.kind === 'success') expect(none.human.split('\n')[0]).toBe('0 workflows:')
})
