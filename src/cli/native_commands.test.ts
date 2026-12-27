import { afterAll, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { which } from '../runtime/runtime'

const directories: string[] = []

afterAll(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

async function bundle_make(): Promise<string> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-edit-runtime-'))
  directories.push(directory)
  const target = path.join(import.meta.dir, 'native_commands.ts')
  const entry = path.join(directory, 'entry.ts')
  const outdir = path.join(directory, 'out')
  fs.writeFileSync(
    entry,
    `import { native_edit } from ${JSON.stringify(target)}\n` +
      `const outcome = await native_edit(1, {} as never, { file: '-' })\n` +
      `process.stdout.write(JSON.stringify(outcome))\n`,
  )
  const built = await Bun.build({
    entrypoints: [entry],
    target: 'node',
    format: 'esm',
    outdir,
    naming: 'entry.mjs',
  })
  expect(built.success).toBe(true)
  return path.join(outdir, 'entry.mjs')
}

function run_entry(runtime: string, bundle: string, input: string) {
  return spawnSync(runtime, [bundle], { input, encoding: 'utf8', timeout: 15_000 })
}

test('an edit from stdin is read on Node as well as Bun', async () => {
  const node = which('node')
  expect(node).not.toBeNull()
  const bundle = await bundle_make()

  for (const runtime of [node ?? '', process.execPath]) {
    const not_json = run_entry(runtime, bundle, 'not json')
    expect(not_json.stderr).toBe('')
    expect(not_json.status).toBe(0)
    expect(JSON.parse(not_json.stdout)).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message: 'The edit file is not JSON.',
    })

    const bad_request = run_entry(runtime, bundle, '{"request_id":"bad"}')
    expect(bad_request.stderr).toBe('')
    expect(bad_request.status).toBe(0)
    expect(JSON.parse(bad_request.stdout)).toMatchObject({
      kind: 'failure',
      code: 'usage_error',
      message: 'request_id is 8 to 64 letters, digits, - or _.',
    })
  }
})
