import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { browser_install, root_container } from './todo_sheet.test'
import { kept_page_install } from './kept_page'
import { KeptField } from './settings_parts'

test('words typed in a field before its view closes are still kept', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const posted: [string, string][] = []
  const keep = async (text: string, base: string) => {
    posted.push([text, base])
    return null
  }
  try {
    await act(async () => {
      root.render(
        createElement(KeptField, {
          label: 'System prompt',
          placeholder: 'What every agent should know',
          length_max: 1000,
          kept: 'old words',
          save: keep,
        }),
      )
    })
    const field = find_node(root_container(root), 'TEXTAREA')
    if (field === null) throw new Error('textarea not found')
    await act(async () => {
      react_props(field).onChange!({ target: { value: 'new words' } })
    })
    expect(posted).toEqual([])
    await act(async () => {
      root.unmount()
    })
    await act(async () => {})
    expect(posted).toEqual([['new words', 'old words']])
  } finally {
    Object.assign(env.doc.documentElement, { dataset: {} })
    kept_page_install()
    env.restore()
  }
})

function react_props(node: StubNode): Record<string, (...args: unknown[]) => void> {
  const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
  if (key === undefined) throw new Error('React props not found on node')
  return (node as unknown as Record<string, Record<string, (...args: unknown[]) => void>>)[key]!
}

function find_node(node: StubNode, tagName: string): StubNode | null {
  if (node.tagName === tagName) return node
  for (const child of node.childNodes) {
    const found = find_node(child, tagName)
    if (found !== null) return found
  }
  return null
}

type StubNode = ReturnType<typeof root_container>
