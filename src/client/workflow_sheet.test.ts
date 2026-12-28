import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Workflow, WorkflowState } from '../shared/workflows'
import { browser_install, root_container } from './todo_sheet.test'
import { WorkflowSheet } from './workflow_sheet'

const board = '0123456789abcdef'
const workflow = (id: string, name: string, recipe: string, created_at_ms: number) =>
  ({ id, name, board, recipe, schedule: null, created_at_ms }) as Workflow
const A = workflow('000000000000000a', 'Digest', 'Summarize.', 1)
const B = workflow('000000000000000b', 'Tidy', 'Tidy.', 2)
const sessions = [{ id: board, name: 'Plans', named_by: 'person' as const, created_at_ms: 1 }]
const state: WorkflowState = { version: 1, cursor: 0, workflows: [A, B], runs: [] }
type Node = ReturnType<typeof root_container>
function walk(root: ReturnType<typeof createRoot>, visit: (node: Node) => void) {
  const step = (node: Node) => {
    visit(node)
    node.childNodes.forEach(step)
  }
  step(root_container(root))
}
function find_button(root: ReturnType<typeof createRoot>, text: string) {
  const found: { onClick: () => void }[] = []
  walk(root, (node) => {
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
    const props = key ? (node as unknown as Record<string, { onClick?: () => void }>)[key]! : null
    if (props?.onClick && node.textContent.includes(text)) found.push({ onClick: props.onClick })
  })
  return found.at(-1) ?? null
}
function find_alert(root: ReturnType<typeof createRoot>): string | null {
  let said: string | null = null
  walk(root, (node) => { if (node.attributes.role === 'alert') said = node.textContent })
  return said
}
test('a refusal of one workflow is not shown on another workflow opened after it', async () => {
  const env = browser_install()
  const proto = Object.getPrototypeOf(env.doc.createElement('DIV')) as Record<string, unknown>
  const first = function (this: { childNodes: { nodeType: number }[] }) {
    return this.childNodes.find((child) => child.nodeType === 1) ?? null
  }
  Object.defineProperty(proto, 'firstElementChild', { configurable: true, get: first })
  Object.assign(proto, {
    getAnimations: () => [], getBoundingClientRect: () => ({ height: 0, width: 0 }),
  })
  const held: { resolve: (response: Response) => void }[] = []
  const fetch0 = globalThis.fetch
  const resize0 = globalThis.ResizeObserver
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({})
    const waiting = Promise.withResolvers<Response>()
    held.push({ resolve: waiting.resolve })
    return waiting.promise
  }) as typeof fetch
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const panel = (w: Workflow | null) =>
    createElement(WorkflowSheet, {
      workflow: w, state, boards: sessions, agents: [], onClose() {}, onChooseBoard() {},
      typed: { current: () => false },
    })
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  try {
    await act(async () => root.render(panel(A)))
    const run = find_button(root, 'Run')
    await act(async () => run!.onClick())
    await act(async () => root.render(panel(null)))
    await act(async () => {
      held[0]!.resolve(Response.json({ message: 'Could not save that change.' }, { status: 500 }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => root.render(panel(B)))
    expect(find_alert(root)).toBeNull()
  } finally {
    for (const one of held) one.resolve(Response.json({}))
    await act(async () => root.unmount())
    globalThis.fetch = fetch0; globalThis.ResizeObserver = resize0; env.restore()
  }
})
