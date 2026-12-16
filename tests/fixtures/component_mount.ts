import { build } from 'esbuild'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { basename } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { whiteboard_protocol } from '../../src/shared/whiteboard'
import { conversation, session } from './component_data'

// One immutable bundle per worker. The board and dist are never touched.
// Pages get fresh storage, fixture replies and React roots.
export async function component_bundle() {
  const { outputFiles } = await build({
    entryPoints: ['tests/fixtures/component.tsx'],
    outdir: 'components',
    write: false,
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    loader: { '.woff2': 'file' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const files = new Map(outputFiles.map((file) => ['/' + basename(file.path), file.contents]))
  // Fulfilling these from the route inlined the entire app twice in every
  // trace. Node 26 stalled merging those ZIP entries, including inline fonts.
  const server = createServer((request, response) => {
    const path = request.url ?? ''
    const body = files.get(path)
    if (request.method !== 'GET' || !body) return response.writeHead(404).end()
    const type = path.endsWith('.css') ? 'text/css'
      : path.endsWith('.woff2') ? 'font/woff2' : 'text/javascript'
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing component server port')
  const close = () => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
  return { origin: 'http://127.0.0.1:' + address.port, files, close }
}

const html = `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/component.css">
<div id="root"></div><script type="module" src="/component.js"></script>`

export async function mount(
  page: Page,
  { origin, files }: Awaited<ReturnType<typeof component_bundle>>,
  scene: 'home' | 'waiting' | 'chat',
) {
  let ended = false
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path === '/') {
      return route.fulfill({
        contentType: 'text/html', body: html, headers: { 'Permissions-Policy': 'microphone=()' },
      })
    }
    if (files.has(path)) return route.continue()
    if (path === '/api/features') return route.fulfill({ json: { features: { ask_reply: true } } })
    if (path === '/api/status') {
      return route.fulfill({ json: { protocol: whiteboard_protocol, session, linked: true } })
    }
    if (path === '/api/whiteboard/chat') {
      const reply = conversation(ended, scene === 'chat')
      const same = url.searchParams.get('since') === String(reply.changes_count)
      return route.fulfill({ json: same ? { ...reply, items: null } : reply })
    }
    if (path === '/api/whiteboard/agent/end' && route.request().postDataJSON().agent === 'Pip') {
      ended = true
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({ status: 404 })
  })
  await page.goto(origin + '/#' + scene)
  await page.locator('#root > *').first().waitFor()
  const ready = await page.evaluate(async () => {
    const fonts = [...await document.fonts.ready]
    return {
      secure: window.isSecureContext,
      loaded: fonts.some((font) => font.status === 'loaded'),
      errors: fonts.filter((font) => font.status === 'error').map((font) => font.family),
    }
  })
  expect(ready).toEqual({ secure: true, loaded: true, errors: [] })
}
