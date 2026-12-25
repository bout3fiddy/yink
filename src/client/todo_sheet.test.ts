import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { BoardSession } from '../shared/board_session'
import type { TodoItem } from '../shared/todos'
import { board_home_chosen, board_home_open_on, board_home_set } from './board_home_open'
import { PageSheets } from './page_sheets'
import { TodoDetailSheet } from './todo_sheet'

// Regression: opening chat from a to-do must hold the board's home closed so the board opens
// directly on its page with chat (#186).
test('opening chat from a to-do opens the board page, not its home', async () => {
  const env = browser_install()
  const board = '0123456789abcdef'
  const item: TodoItem = {
    id: '12345678', status: 'open', title: 'Check the answer', note: null, project: null,
    board, who: null, event: null, key: null, due_date: null, created_at_ms: 1,
    updated_at_ms: 1, expires_at_ms: null, done_at_ms: null,
  }
  const session: BoardSession = { id: board, name: 'Plans', named_by: 'person', created_at_ms: 1 }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => {
      root.render(
        createElement(TodoDetailSheet, {
          item, projects: [], boards: [session], muted_boards: [], onClose() {},
          onChooseBoard: board_home_chosen,
        }),
      )
    })
    const chat = find_button(root_container(root), 'Chat')
    expect(chat).not.toBeNull()
    await act(async () => {
      react_props(chat!).onClick()
    })
    expect(board_home_open_on()).toBeNull()
  } finally {
    await act(async () => {
      root.unmount()
    })
    board_home_set(null)
    env.restore()
  }
})

// Home left while the sheet is still going down chooses no board, so the next choice of that board
// opens on its home again (#192).
test('a page left before its sheet has gone holds no board to its page', async () => {
  const env = browser_install('1000ms')
  const board = '0123456789abcdef'
  const none = { note: null, project: null, who: null, due_date: null }
  const item = { id: '12345678', status: 'open', title: 'Check the answer', board, ...none }
  const list = [{ id: board, name: 'Plans', named_by: 'person', created_at_ms: 1 }]
  const views = {
    ask: null,
    todo: { enabled: true, selected: item, close_detail() {}, snapshot: { state: null } },
    flow: { enabled: false, selected: null },
  }
  const props = { views, asks: [], list, projects: [], agents: [], onChoose: board_home_chosen }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(PageSheets, props as never)))
    await act(async () => react_props(find_button(root_container(root), 'Chat')!).onClick())
    await act(async () => root.unmount())
    expect(board_home_open_on()).toBeNull()
    board_home_chosen(board)
    expect(board_home_open_on()).toBe(board)
  } finally {
    board_home_set(null)
    env.restore()
  }
})

function root_container(root: ReturnType<typeof createRoot>): StubNode {
  type Internal = { _internalRoot: { containerInfo: StubNode } }
  return (root as unknown as Internal)._internalRoot.containerInfo
}

function react_props(node: StubNode): { onClick: () => void } {
  const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
  if (key === undefined) throw new Error('React props not found on button')
  return (node as unknown as Record<string, { onClick: () => void }>)[key]!
}

function find_button(node: StubNode, text: string): StubNode | null {
  if (node.tagName === 'BUTTON' && node.textContent.includes(text)) return node
  for (const child of node.childNodes) {
    const found = find_button(child, text)
    if (found !== null) return found
  }
  return null
}

class StubNode extends EventTarget {
  nodeType: number
  nodeName: string
  tagName: string
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  ownerDocument: StubDoc | null
  parentNode: StubNode | null = null
  childNodes: StubNode[] = []
  attributes: Record<string, string> = {}
  style = { setProperty() {}, removeProperty() {} }
  private text = ''
  constructor(type: number, name: string, doc: StubDoc | null) {
    super()
    this.nodeType = type
    this.nodeName = name
    this.tagName = name
    this.ownerDocument = doc
  }
  appendChild(child: StubNode) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore(child: StubNode, before: StubNode | null) {
    child.parentNode = this
    const at = before ? this.childNodes.indexOf(before) : -1
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    return child
  }
  removeChild(child: StubNode) {
    const at = this.childNodes.indexOf(child)
    if (at >= 0) this.childNodes.splice(at, 1)
    child.parentNode = null
    return child
  }
  setAttribute(key: string, value: string) { this.attributes[key] = String(value) }
  removeAttribute(key: string) { delete this.attributes[key] }
  get firstChild(): StubNode | null { return this.childNodes[0] ?? null }
  get lastChild(): StubNode | null { return this.childNodes.at(-1) ?? null }
  get nextSibling(): StubNode | null {
    const list = this.parentNode?.childNodes
    return list ? (list[list.indexOf(this) + 1] ?? null) : null
  }
  get textContent(): string {
    return this.nodeType === 3 ? this.text : this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    if (this.nodeType === 3) this.text = value
    else {
      this.childNodes =
        value && this.ownerDocument ? [this.ownerDocument.createTextNode(value)] : []
    }
  }
  contains(node: StubNode): boolean {
    return node === this || this.childNodes.some((child) => child.contains(node))
  }
  get parentElement() { return this.parentNode }
  focus() {}
  blur() {}
}

class StubDoc extends StubNode {
  documentElement: StubNode
  body: StubNode
  activeElement: StubNode
  constructor() {
    super(9, '#document', null)
    this.documentElement = new StubNode(1, 'HTML', this)
    this.body = new StubNode(1, 'BODY', this)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }
  createElement(tag: string) { return new StubNode(1, tag.toUpperCase(), this) }
  createElementNS(_ns: string, tag: string) { return new StubNode(1, tag.toUpperCase(), this) }
  createTextNode(text: string) {
    const node = new StubNode(3, '#text', this)
    node.textContent = text
    return node
  }
  createComment() { return new StubNode(8, '#comment', this) }
  getElementById() { return null }
  querySelector() { return null }
  querySelectorAll() { return [] }
  getSelection() { return null }
}

function browser_install(motion = '') {
  const doc = new StubDoc()
  const media = { matches: true, addEventListener() {}, removeEventListener() {} }
  const entries: Record<string, unknown> = {
    document: doc,
    window: Object.assign(new EventTarget(), {
      document: doc, matchMedia: () => media, location: { reload() {} },
      requestAnimationFrame: () => 0, cancelAnimationFrame() {}, HTMLIFrameElement: class {},
      setTimeout, clearTimeout,
    }),
    navigator: {},
    HTMLElement: StubNode,
    Element: StubNode,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => motion }),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(entries).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  return {
    doc,
    restore() {
      for (const [key, prior] of saved) {
        if (prior) Object.defineProperty(globalThis, key, prior)
        else Reflect.deleteProperty(globalThis, key)
      }
    },
  }
}
export { browser_install, root_container }
