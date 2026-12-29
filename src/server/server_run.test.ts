import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

test('a voice note accepted before shutdown is written before the board exits', async () => {
  const { gif_made } = await import('../shared/gif_fixture')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-run-voice-'))
  const data = path.join(root, 'data')
  const static_directory = path.join(root, 'static')
  fs.mkdirSync(static_directory)
  fs.mkdirSync(path.join(data, 'telemetry', 'voice'), { recursive: true })
  fs.writeFileSync(path.join(static_directory, 'index.html'), '<html><title>Yink</title></html>')
  const [asked, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const gif = new Uint8Array(gif_made(4, 2, [{ ms: 100, fill: 1 }, { ms: 100, fill: 2 }]))
  const giphy = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch() {
      asked.resolve()
      await release.promise
      return new Response(gif, { headers: { 'content-type': 'image/gif' } })
    },
  })
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() })
  const port = probe.port
  probe.stop(true)
  const module_url = pathToFileURL(path.join(import.meta.dir, 'server_run.ts')).href
  const script = `const { server_run } = await import(${JSON.stringify(module_url)});` +
    `const result = await server_run({ port: ${port}, data_directory: ${JSON.stringify(data)},` +
    ` static_directory: ${JSON.stringify(static_directory)} }); console.log(result.kind);`
  const child = spawn(process.execPath, ['-e', script], {
    stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, YINK_GIPHY_PORT: `${giphy.port}` },
  })
  let exited = false
  const gone = new Promise<void>((done) => child.once('exit', () => { exited = true; done() }))
  try {
    let seen = ''
    child.stdout!.on('data', (chunk: Buffer) => { seen += chunk.toString() })
    const ready = Date.now() + 15_000
    while (!seen.includes('serving') && !exited && Date.now() < ready) await Bun.sleep(10)
    expect(seen).toContain('serving')
    const key = fs.readFileSync(path.join(data, 'whiteboard.key'), 'utf8')
    const base = `http://127.0.0.1:${port}/api/whiteboard`
    const linked = await fetch(`${base}/link`, { method: 'POST', body: JSON.stringify({
      protocol: whiteboard_protocol, owner: 'owner',
    }), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` } })
    const { session } = (await linked.json()) as { session: string }
    const voice = { session, type: 'audio/webm', seconds: 2.5, audio: 'GkXfowEBAQEBAQEB' }
    const sending = fetch(`${base}/event/voice?session=${session}`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'sketch_notify', include_sketch: false,
        request_id: '00000000-0000-7100-8000-000000000001', voice,
        crop: { session, giphy: { id: 'cat1', searched: 'cat', title: 'Cat' } } }) })
      .catch(() => undefined)
    expect(await Promise.race([asked.promise.then(() => true),
      Bun.sleep(10_000).then(() => false)])).toBe(true)
    child.kill('SIGTERM')
    await Bun.sleep(100)
    release.resolve()
    await Promise.race([gone, Bun.sleep(15_000)])
    expect(exited).toBe(true)
    await sending
    const voice_dir = path.join(data, 'telemetry', 'voice')
    const notes = [...new Bun.Glob('**/notes.jsonl').scanSync({ cwd: voice_dir })]
      .map((file) => fs.readFileSync(path.join(voice_dir, file), 'utf8')).join('')
    expect(notes).toContain('00000000-0000-7100-8000-000000000001')
  } finally {
    release.resolve()
    giphy.stop(true)
    if (!exited) child.kill('SIGKILL')
    await gone
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
