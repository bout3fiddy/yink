import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { use_board_multiplayer } from './multiplayer_data'

// Ending a room only retires the invitation once the server confirms it.
// A failed kick leaves the room and its code live, so the client must keep it.
test('a failed End room keeps the live invite and a later success retires it', async () => {
  const env = browser_install()
  const before = globalThis.fetch
  const board = '0123456789abcdef'
  const invite = { code: 'abc', url: 'https://yink.test/?guest=abc', expires_ms: 60_000 }
  const guest = { id: 'g-1', name: 'Sam', admitted_ms: 1 }
  const requests: string[] = []
  let fail_kick = true
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      requests.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.includes('/invite?')) return Response.json(invite)
      if (path.includes('/kick?')) {
        if (fail_kick) {
          return Response.json({ message: 'Could not reach the computer.' }, { status: 503 })
        }
        return Response.json({ status: 'ended', removed: 1 })
      }
      return Response.json({
        owner_name: 'Owner',
        messages: [],
        drafts: [],
        knocks: [],
        guests: fail_kick ? [guest] : [],
        guest_shapes_count: 0,
      })
    },
    { preconnect: before.preconnect },
  )

  let room!: ReturnType<typeof use_board_multiplayer>
  function Harness() {
    room = use_board_multiplayer(board, true)
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await act(async () => {
      await room.invite_create()
    })
    expect(room.invite).toEqual(invite)

    await act(async () => {
      await room.end_room()
    })
    expect(room.error).toBe('Could not reach the computer.')
    expect(requests).toContain(`POST /api/multiplayer/kick?session=${board}`)
    expect(room.invite).toEqual(invite)

    fail_kick = false
    await act(async () => {
      await room.end_room()
    })
    expect(room.error).toBeNull()
    expect(room.invite).toBeNull()
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

test('a failed End room does not discard an in-flight invite reissue', async () => {
  const env = browser_install()
  const before = globalThis.fetch
  const board = '0123456789abcdef'
  const first = { code: 'aaa', url: 'https://yink.test/?guest=aaa', expires_ms: 60_000 }
  const next = { code: 'bbb', url: 'https://yink.test/?guest=bbb', expires_ms: 120_000 }
  let issued = 0
  const release = Promise.withResolvers<void>()
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/invite?')) {
        issued += 1
        if (issued === 1) return Response.json(first)
        await release.promise
        return Response.json(next)
      }
      if (path.includes('/kick?')) {
        return Response.json({ message: 'Try again.' }, { status: 503 })
      }
      return Response.json({
        owner_name: 'Owner',
        messages: [],
        drafts: [],
        knocks: [],
        guests: [],
        guest_shapes_count: 0,
      })
    },
    { preconnect: before.preconnect },
  )

  let room!: ReturnType<typeof use_board_multiplayer>
  function Harness() {
    room = use_board_multiplayer(board, true)
    return null
  }
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    await act(async () => {
      await room.invite_create()
    })
    expect(room.invite).toEqual(first)

    let reissue!: Promise<void>
    await act(async () => {
      reissue = room.invite_create()
      await room.end_room()
    })
    expect(room.error).toBe('Try again.')
    expect(room.invite).toEqual(first)

    await act(async () => {
      release.resolve()
      await reissue
    })
    expect(room.invite).toEqual(next)
  } finally {
    release.resolve()
    await act(async () => root.unmount())
    globalThis.fetch = before
    env.restore()
  }
})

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
  setAttribute(key: string, value: string) {
    this.attributes[key] = String(value)
  }
  removeAttribute(key: string) {
    delete this.attributes[key]
  }
  get firstChild(): StubNode | null {
    return this.childNodes[0] ?? null
  }
  get lastChild(): StubNode | null {
    return this.childNodes.at(-1) ?? null
  }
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
  get parentElement() {
    return this.parentNode
  }
  focus() {}
  blur() {}
}

class StubDoc extends StubNode {
  documentElement: StubNode
  body: StubNode
  activeElement: StubNode
  visibilityState = 'visible'
  constructor() {
    super(9, '#document', null)
    this.documentElement = new StubNode(1, 'HTML', this)
    this.body = new StubNode(1, 'BODY', this)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }
  createElement(tag: string) {
    return new StubNode(1, tag.toUpperCase(), this)
  }
  createElementNS(_ns: string, tag: string) {
    return new StubNode(1, tag.toUpperCase(), this)
  }
  createTextNode(text: string) {
    const node = new StubNode(3, '#text', this)
    node.textContent = text
    return node
  }
  createComment() {
    return new StubNode(8, '#comment', this)
  }
  getElementById() {
    return null
  }
  querySelector() {
    return null
  }
  querySelectorAll() {
    return []
  }
  getSelection() {
    return null
  }
}

function browser_install() {
  const doc = new StubDoc()
  const entries: Record<string, unknown> = {
    document: doc,
    window: Object.assign(new EventTarget(), {
      document: doc,
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      HTMLIFrameElement: class {},
    }),
    HTMLElement: StubNode,
    Element: StubNode,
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
