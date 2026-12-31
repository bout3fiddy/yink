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

test('a page held while its folder closes still offers its actions on release', async () => {
  jest.useFakeTimers()
  const env = browser_install('0ms')
  const savedResize = (globalThis as any).ResizeObserver
  ;(globalThis as any).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
  const proto: any = Object.getPrototypeOf(Object.getPrototypeOf(env.doc))
  Object.assign(proto, {
    setPointerCapture() {}, hasPointerCapture: () => false, getAnimations: () => [],
    querySelectorAll: () => [], querySelector: () => null, closest: () => null,
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0,
      width: 0, height: 0 }),
  })
  Object.defineProperty(proto, 'firstElementChild', { configurable: true,
    get(this: any) { return (this.childNodes ?? []).find((c: any) => c.nodeType === 1) ?? null } })
  const opening = (folders: readonly string[]) => ({
    editor: {} as Editor, tree: folders_tree([folder], records),
    listed: pages_listed(records, null), current: 'page:c', editable: true,
    opening: folders, naming: false,
    marks: () => ({ tally: tally_none, working: false, listening: false }),
    onNamed() {}, onTurn() {}, onNewPage() {},
  })
  const pointer = (type: string, target: unknown) => {
    const event = new Event(type)
    Object.defineProperties(event, {
      target: { value: target }, button: { value: 0 }, isPrimary: { value: true },
      pointerId: { value: 1 }, clientX: { value: 10 }, clientY: { value: 10 },
    })
    return event
  }
  const react_props = (node: any) =>
    node[Object.keys(node).find((name) => name.startsWith('__reactProps$'))!]
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(PagesTree, opening([folder.id]))))
    const container = root_container(root)
    const row = find(container, (n: any) => n.tagName === 'LI' && n.textContent.includes('A'))
    const nav = find(container, (n: any) => n.tagName === 'NAV')
    expect(row).not.toBeNull(); expect(nav).not.toBeNull()
    const target: any = {
      closest: (s: string) => s === '.rail__link' ? target
        : s === '[data-board]' ? { dataset: { board: row.attributes['data-board'] } }
        : null,
    }
    nav.dispatchEvent(pointer('pointerdown', target))
    await act(async () => { jest.advanceTimersByTime(350) })
    await act(async () => root.render(createElement(PagesTree, opening([]))))
    await act(async () => { nav.dispatchEvent(pointer('pointerup', nav)) })
    const menu = find(container, (n: any) =>
      n.attributes?.role === 'menu' && n.attributes?.['aria-label'] === 'Actions for A')
    expect(menu).not.toBeNull()
    expect(find(container, (n: any) =>
      n.attributes?.role === 'menu' && n.attributes?.['aria-label'] === 'Actions for B')).toBeNull()
    const item = find(menu, (n: any) => n.tagName === 'BUTTON' && n.textContent.includes('Rename'))
    expect(item).not.toBeNull()
    await act(async () => {
      react_props(item).onClick()
      react_props(menu).onClick()
    })
    const field = find(container, (n: any) =>
      n.tagName === 'INPUT' && n.attributes?.['aria-label'] === 'Page name')
    expect(field).not.toBeNull()
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    env.restore()
    if (savedResize === undefined) delete (globalThis as any).ResizeObserver
    else (globalThis as any).ResizeObserver = savedResize
    jest.useRealTimers()
  }
})

function drag_pointer(type: string, y: number, target: unknown) {
  const event = new Event(type)
  Object.defineProperties(event, {
    target: { value: target },
    button: { value: 0 },
    isPrimary: { value: true },
    pointerId: { value: 1 },
    clientX: { value: 10 },
    clientY: { value: y },
  })
  return event
}

function drag_browser() {
  const env = browser_install('0ms')
  const savedResize = (globalThis as any).ResizeObserver
  ;(globalThis as any).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
  const proto: any = Object.getPrototypeOf(Object.getPrototypeOf(env.doc))
  Object.defineProperty(proto, 'firstElementChild', {
    configurable: true,
    get(this: any) {
      return (this.childNodes ?? []).find((c: any) => c.nodeType === 1) ?? null
    },
  })
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1
  const win = globalThis.window as any
  win.requestAnimationFrame = (cb: FrameRequestCallback) => (frames.set(next, cb), next++)
  win.cancelAnimationFrame = (id: number) => void frames.delete(id)
  const done = () => {
    env.restore()
    if (savedResize === undefined) delete (globalThis as any).ResizeObserver
    else (globalThis as any).ResizeObserver = savedResize
  }
  return { env, frames, done }
}

function folders_drag_env() {
  const page_a = 'page:a'
  const page_b = 'page:b'
  const page_c = 'page:c'
  const pages = new Map<string, any>([
    [page_a, { id: page_a, index: 'a1', name: 'A', meta: { folder: folder.id, folder_place: 0 } }],
    [page_b, { id: page_b, index: 'a2', name: 'B', meta: { folder: folder.id, folder_place: 1 } }],
    [page_c, { id: page_c, index: 'a3', name: 'C', meta: {} }],
  ])
  const state = { meta: { folders: [{ id: folder.id, name: folder.name }] } }
  const editor = {
    getDocumentSettings: () => ({ meta: state.meta }),
    updateDocumentSettings: (settings: any) => { state.meta = settings.meta; return editor },
    getPages: () => [...pages.values()],
    getPage: (page: any) => pages.get(typeof page === 'string' ? page : page.id),
    updatePage: (partial: any) => {
      pages.set(partial.id, { ...pages.get(partial.id), ...partial })
      return editor
    },
    run: (fn: () => void) => { fn(); return editor },
  } as unknown as Editor
  const tree_props = () => {
    const raw = [...pages.values()]
    return {
      editor,
      tree: folders_tree([folder], raw),
      listed: pages_listed(raw, null),
      current: page_a,
      editable: true,
      opening: [folder.id],
      naming: false,
      marks: () => ({ tally: tally_none, working: false, listening: false }),
      onNamed() {},
      onTurn() {},
      onNewPage() {},
    }
  }
  return { page_a, page_b, pages, tree_props }
}

test('a remote page filing survives a drop from an older drag', async () => {
  jest.useFakeTimers()
  const browser = drag_browser()
  const { page_a, page_b, pages, tree_props } = folders_drag_env()
  const find_all = (node: any, want: (n: any) => boolean): any[] =>
    (want(node) ? [node] : []).concat(node.childNodes.flatMap((c: any) => find_all(c, want)))
  const root = createRoot(browser.env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(PagesTree, tree_props())))
    const container = root_container(root) as any
    const nav: any = find(container, (n: any) => n.tagName === 'NAV')
    expect(nav).not.toBeNull()
    Object.assign(nav, {
      setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
      clientTop: 0, scrollTop: 0,
      getBoundingClientRect: () => ({
        top: 0, bottom: 1000, left: 0, right: 100, width: 100, height: 1000,
      }),
    })
    const rows = () => {
      const found = find_all(nav, (n: any) =>
        n.tagName === 'LI' && n.attributes['data-board'] !== undefined,
      )
      found.forEach((row: any, index: number) => {
        row.dataset = { board: row.attributes['data-board'] }
        row.offsetParent = nav
        row.offsetTop = index * 40
        row.offsetHeight = 40
        row.closest = (selector: string) =>
          selector === '[data-held]' && row.attributes['data-held'] !== undefined ? row : null
      })
      return found
    }
    nav.querySelectorAll = (selector: string) => (selector.includes('data-board') ? rows() : [])
    const row_a = () =>
      find_all(nav, (n: any) => n.tagName === 'LI' && n.textContent.includes('A'))[0]
    const hold: any = {
      closest: (selector: string) =>
        selector === '.rail__link'
          ? hold
          : selector === '[data-board]'
            ? { dataset: { board: row_a().attributes['data-board'] } }
            : null,
    }
    await act(async () => {
      nav.dispatchEvent(drag_pointer('pointerdown', 10, hold))
      jest.advanceTimersByTime(350)
    })
    await act(async () => {
      pages.set(page_b, { ...pages.get(page_b), meta: { folder_place: 0 } })
      root.render(createElement(PagesTree, tree_props()))
    })
    await act(async () => {
      nav.dispatchEvent(drag_pointer('pointermove', 200, nav))
      const jobs = [...browser.frames.values()]
      browser.frames.clear()
      for (const job of jobs) job(0)
    })
    await act(async () => { nav.dispatchEvent(drag_pointer('pointerup', 200, nav)) })
    const final = folders_tree([folder], [...pages.values()])
    expect(pages.get(page_b).meta?.['folder']).toBeUndefined()
    expect(final.loose).toContain(page_b)
    expect(final.loose).toContain(page_a)
    expect(final.folders[0]!.pages).toEqual([])
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    browser.done()
    jest.useRealTimers()
  }
})
