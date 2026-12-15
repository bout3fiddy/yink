import { build } from 'esbuild'
import { basename } from 'node:path'
import type { Page } from '@playwright/test'
import { whiteboard_protocol } from '../../src/shared/whiteboard'
import { conversation, session } from './component_data'

// Use Vite's pinned esbuild once per worker. No server, files in dist or
// test-only entry point in the shipped app. Pages get fresh storage and React roots.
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
    loader: { '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  return new Map(outputFiles.map((file) => ['/' + basename(file.path), Buffer.from(file.contents)]))
}

const origin = 'https://components.invalid'
const html = `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/component.css">
<div id="root"></div><script type="module" src="/component.js"></script>`

export async function mount(
  page: Page,
  files: Awaited<ReturnType<typeof component_bundle>>,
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
    const body = files.get(path)
    if (body) {
      const contentType = path.endsWith('.css') ? 'text/css' : 'text/javascript'
      return route.fulfill({ contentType, body })
    }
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
  await page.evaluate(async () => { await document.fonts.ready })
}
