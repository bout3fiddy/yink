import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { browser_install, root_container } from './todo_sheet.test'
import { SettingsPage } from './settings_page'

type Stub = ReturnType<typeof root_container>
const nodes = (node: Stub): Stub[] => [node, ...node.childNodes.flatMap(nodes)]
const props_of = (node: Stub) => {
  const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))!
  return (node as never as Record<string, Record<string, (e: unknown) => void>>)[key]!
}
function press(root: Root, text: string) {
  const button = nodes(root_container(root)).filter(
    (node) => node.tagName === 'BUTTON' && node.textContent.includes(text),
  ).at(-1)!
  return act(async () => props_of(button).onClick?.({ currentTarget: button }))
}
async function start(hold_first: boolean) {
  const env = browser_install()
  const win = globalThis.window as unknown as Record<string, unknown>
  win.setInterval = setInterval; win.clearInterval = clearInterval
  const said: string[] = [], fetch0 = globalThis.fetch, resize0 = globalThis.ResizeObserver
  let hear = 'here', held = hold_first, release: () => void = () => {}
  const way = new Promise<void>((ok) => (release = ok))
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (!init || init.method !== 'POST') {
      if (url.includes('/api/features')) return Response.json({ features: { multiplayer: false } })
      if (url.includes('/api/settings')) {
        return Response.json({ prompt: '', agents: [], version: '2.1.0', voice: { hear } })
      }
      return Response.json({})
    }
    const body = JSON.parse(String(init.body)) as { hear?: string }
    if (held) { held = false; await way }
    hear = body.hear ?? hear
    said.push(hear)
    return Response.json({})
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  await act(async () => root.render(createElement(SettingsPage, { entry: 0, onHome() {} })))
  return { root, said, send: () => release(), finish: async () => {
    release()
    await act(async () => root.unmount())
    globalThis.fetch = fetch0
    globalThis.ResizeObserver = resize0
    env.restore()
  } }
}
test('a slower earlier voice choice does not undo the one just saved', async () => {
  const page = await start(true)
  try {
    await press(page.root, 'Voice heard by')
    await press(page.root, 'This computer')
    await press(page.root, 'OpenAI')
    const find = (tag: string) => nodes(root_container(page.root)).find((n) => n.tagName === tag)!
    const field = nodes(root_container(page.root)).find((node) =>
      node.tagName === 'INPUT' && node.attributes['aria-label'] === 'OpenAI key')!
    await act(async () => {
      ;(field as unknown as { value: string }).value = 'sk-test'
      props_of(field).onChange?.({ currentTarget: field, target: field })
    })
    await act(async () => props_of(find('FORM')).onSubmit?.({ preventDefault() {} }))
    page.send()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(page.said).toEqual(['here', 'openai'])
  } finally { await page.finish() }
})
