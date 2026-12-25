import { expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Editor } from 'tldraw'
import { pages_listed } from './board_pages'
import { PagesTree } from './page_folders_view'
import { folders_tree } from '../shared/page_folders'
import { tally_none } from './rail_mark'
import { browser_install, root_container } from './todo_sheet.test'
const find = (n: any, want: (x: any) => boolean): any => {
  if (want(n)) return n
  for (const c of n.childNodes) { const hit = find(c, want); if (hit) return hit }
  return null
}
const folder = { id: 'f'.repeat(16), name: 'Folder' }
const records = [
  { id: 'page:a', index: 'a1', name: 'A', meta: { folder: folder.id, folder_place: 0 } },
  { id: 'page:b', index: 'a2', name: 'B', meta: { folder: folder.id, folder_place: 1 } },
  { id: 'page:c', index: 'a3', name: 'C', meta: {} },
]
const props = (list: typeof records) => ({
  editor: {} as Editor, tree: folders_tree([folder], list), listed: pages_listed(list, null),
  current: 'page:a', editable: true, opening: [], naming: false,
  marks: () => ({ tally: tally_none, working: false, listening: false }),
  onNamed() {}, onTurn() {}, onNewPage() {},
})
test('deleting a held page keeps the remaining pages listed', async () => {
  jest.useFakeTimers()
  const env = browser_install()
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(env.doc))
  Object.assign(proto, {
    setPointerCapture() {}, hasPointerCapture: () => false, getAnimations: () => [],
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0,
      width: 0, height: 0 }),
  })
  const holder = env.doc.createElement('DIV')
  const root = createRoot(holder as unknown as Element)
  try {
    await act(async () => root.render(createElement(PagesTree, props(records))))
    const container = root_container(root)
    const row = find(container, (n) => n.tagName === 'LI' && n.textContent.includes('C'))
    const nav = find(container, (n) => n.tagName === 'NAV')
    expect(row).not.toBeNull(); expect(nav).not.toBeNull()
    const target: any = {
      closest: (s: string) => s === '.rail__link' ? target
        : s === '[data-board]' ? { dataset: { board: row.attributes['data-board'] } }
        : null,
    }
    const event = new Event('pointerdown', { bubbles: true })
    Object.defineProperties(event, {
      target: { value: target }, button: { value: 0 }, isPrimary: { value: true },
      pointerId: { value: 1 }, clientX: { value: 10 }, clientY: { value: 10 },
    })
    nav.dispatchEvent(event)
    await act(async () => { jest.advanceTimersByTime(350) })
    let failure: unknown = null
    try {
      const remaining = records.slice(0, 2)
      await act(async () => root.render(createElement(PagesTree, props(remaining))))
    } catch (error) {
      failure = error
    }
    expect(failure).toBeNull()
    const gone = (n: any) => n.tagName === 'LI' && n.textContent.includes('C')
    expect(find(container, gone)).toBeNull()
    expect(container.textContent).toContain('2 pages')
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    env.restore(); jest.useRealTimers()
  }
})
