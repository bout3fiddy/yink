// Shared process harness for CLI integration tests against temporary storage.
import { expect } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { whiteboard_protocol } from '../shared/whiteboard'
import { png_blank } from '../shared/png'
import { test_pen_draw } from '../simulation/test_pen'
import { port_free as disposable_port } from '../../tests/board_child'

const entry = path.join(import.meta.dir, 'main.ts')
export const png = png_blank().slice()
export const protocol = String(whiteboard_protocol)
export type Json = Record<string, any>

export async function cli(directory: string, ...args: string[]) {
  return cli_from(process.cwd(), directory, ...args)
}

// The command run from a folder, as an agent runs it, with paths given from there.
export async function cli_from(cwd: string, directory: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, entry, ...args], {
    cwd,
    env: {
      ...process.env,
      BOARD_DATA_DIR: directory,
      TMPDIR: directory,
      // No agents of this computer's: a workflow's run must not start a real one here.
      XDG_CONFIG_HOME: directory,
      PATH: `${directory}:${process.env.PATH}`,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const stdout = await new Response(child.stdout).text()
  const exit_code = await child.exited
  const json = args.includes('--json') ? (JSON.parse(stdout) as Json) : {}
  return { exit_code, json, stdout }
}

export function cli_harness() {
  const directories: string[] = []

  const directory_create = () => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-cli-')))
    directories.push(directory)

    for (const opener of ['open', 'xdg-open']) {
      fs.writeFileSync(path.join(directory, opener), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    }

    return directory
  }

  const daemon = async () => {
    const dir = directory_create()
    // Keep the address free of outgoing connections across a real stop and
    // restart. A later link can otherwise start a different board on another port.
    const port = await disposable_port()
    const run = async (...args: string[]) => (await cli(dir, ...args, '--json')).json
    expect((await run('status')).exit_code).toBe(2)
    const start = async () => {
      const result = await run('start', '--no-open', '--port', String(port))
      expect(result).toMatchObject({ status: 'success', port })
      return result
    }
    const started = await start()
    expect(started).toMatchObject({ code: 'started', port, stage_opened: false })
    expect(started.draw_url).toEndWith(`:${port}/draw`)
    return { dir, port, run, start, started, origin: `http://127.0.0.1:${port}` }
  }

  const draw = async (board: Awaited<ReturnType<typeof daemon>>, session: string) => {
    const status = () => board.run('status', '--session', session)
    await test_pen_draw(
      board.port,
      `shape:pen-${session}`,
      async () => (await status()).shapes_count === 1,
      session,
    )
    expect((await board.run('fetch', '--session', session, '--no-open')).code).toBe('stage_closed')
    const { document_hash } = await status()
    const url = `${board.origin}/api/drawing.png?document_hash=${document_hash}&session=${session}`
    expect((await fetch(url, { method: 'PUT', body: png })).status).toBe(204)
    return document_hash
  }

  const cleanup = async () => {
    for (const directory of directories.splice(0)) {
      if (fs.existsSync(path.join(directory, 'server.json'))) {
        await cli(directory, 'stop', '--json')
      }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }

  return { directory_create, daemon, draw, cleanup }
}
