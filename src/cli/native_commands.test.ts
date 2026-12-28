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

test('a forward wall-clock correction keeps scenes within their grace', async () => {
  const { outputs_prune, scene_kept_ms } = await import('./native_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-kept-')))
  directories.push(root)
  const native = path.join(root, 'sessions', 'acc4ecca1f00000c', 'native')
  fs.mkdirSync(native, { recursive: true })
  const now = Date.now()
  const at = (name: string, age_ms: number) => {
    const file = path.join(native, name)
    fs.writeFileSync(file, '{}')
    const seconds = (now - age_ms) / 1000
    fs.utimesSync(file, seconds, seconds)
    return file
  }
  const building = at('scene-1-1.json', 60_000)
  const written = at('scene-2-2.json', 0)
  const other = path.join(root, 'sessions', '6a4e7f0b7700000e', 'native')
  fs.mkdirSync(other, { recursive: true })
  const sibling = path.join(other, 'scene-1-1.json')
  fs.writeFileSync(sibling, '{}')
  const sibling_seconds = (now - 60_000) / 1000
  fs.utimesSync(sibling, sibling_seconds, sibling_seconds)
  outputs_prune(written, now, null)
  expect(fs.existsSync(building)).toBe(true)
  outputs_prune(written, now + scene_kept_ms + 1_000, null)
  expect(fs.existsSync(building)).toBe(true)
  expect(fs.existsSync(sibling)).toBe(true)
})
