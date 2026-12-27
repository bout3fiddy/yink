import { expect, test } from 'bun:test'
import { act, createElement as make } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import fs from 'node:fs'
import path from 'node:path'

const client = import.meta.dir
const root = path.resolve(client, '../..')
function mirror_make(): string {
  const temp = fs.mkdtempSync(path.join(root, '.late-'))
  fs.mkdirSync(path.join(temp, 'src/client'), { recursive: true })
  fs.symlinkSync(path.join(root, 'src/shared'), path.join(temp, 'src/shared'), 'dir')
  const files = ['late_pages.tsx', 'canvas_css.ts', 'button.tsx', 'icons.tsx']
  for (const name of files) {
    fs.copyFileSync(path.join(client, name), path.join(temp, 'src/client', name))
  }
  return temp
}

function browser_make() {
  const win = new Window({ url: 'http://localhost/' })
  const doc = win.document
  const values: Record<string, unknown> = {
    window: win, document: doc, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element,
  }
  const prior = Object.entries(values).map(([key, value]) => {
    const was = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, was] as const
  })
  const head = doc.head
  const prepend = head.prepend.bind(head)
  head.prepend = (node: unknown) => {
    prepend(node as never)
    queueMicrotask(() => (node as { onload?: () => void }).onload?.())
  }
  return {
    doc,
    restore() {
      win.close()
      for (const [key, was] of [...prior].reverse()) {
        if (was) Object.defineProperty(globalThis, key, was)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}

test('a late page that cannot load shows words and tries again', async () => {
  const temp = mirror_make()
  const browser = browser_make()
  const box = browser.doc.createElement('div')
  const react_root = createRoot(box as unknown as Element)
  try {
    const late = await import(path.join(temp, 'src/client/late_pages.tsx'))
    try {
      await act(async () => react_root.render(make(late.DrawPage, {})))
      await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
    } catch {}
    expect((box.textContent ?? '').length).toBeGreaterThan(0)
    const page = path.join(temp, 'src/client/draw_page.tsx')
    fs.writeFileSync(page, "import { createElement } from 'react'\n" +
      "export const DrawPage = () => createElement('div', null, 'Board open')\n")
    const button = box.querySelector('button') as unknown as { click(): void } | null
    expect(button).not.toBeNull()
    await act(async () => button!.click())
    for (let turn = 0; turn < 20 && !box.textContent?.includes('Board open'); turn++) {
      await act(async () => new Promise<void>((done) => setTimeout(done, 0)))
    }
    expect(box.textContent).toContain('Board open')
  } finally {
    await act(async () => react_root.unmount())
    browser.restore()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
