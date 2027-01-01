import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { browser_install, root_container } from './todo_sheet.test'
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
    env.restore()
  }
})

test('a field says Saved once its words are kept, and still when they come back', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const show = (kept: string) =>
    act(async () => {
      root.render(
        createElement(KeptField, {
          label: 'Your name',
          placeholder: '',
          length_max: 100,
          kept,
          save: async () => null,
        }),
      )
    })
  const says_saved = () => find_node(root_container(root), 'P')!.childNodes.length > 0
  const field = () => react_props(find_node(root_container(root), 'TEXTAREA')!)
  try {
    await show('')
    await act(async () => field().onBlur!())
    expect(says_saved()).toBe(false)
    await act(async () => field().onChange!({ target: { value: 'Maya' } }))
    await act(async () => field().onBlur!())
    expect(says_saved()).toBe(true)
    await show('Maya')
    expect(says_saved()).toBe(true)
    await show('Ada')
    expect(says_saved()).toBe(false)
  } finally {
    await act(async () => root.unmount())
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

test('a poll from another device does not replace words typed during a save', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const posted: [string, string][] = []
  let release: () => void = () => {}
  const held = new Promise<void>((ok) => (release = ok))
  let waits = true
  const keep = async (text: string, base: string) => {
    posted.push([text, base])
    if (waits) {
      waits = false
      await held
    }
    return null
  }
  const show = (kept: string) =>
    act(async () => {
      root.render(
        createElement(KeptField, {
          label: 'System prompt',
          placeholder: '',
          length_max: 100,
          kept,
          save: keep,
        }),
      )
    })
  const field = () => find_node(root_container(root), 'TEXTAREA')!
  const value = () => (field() as unknown as { value: string }).value
  try {
    await show('A')
    await act(async () => react_props(field()).onChange!({ target: { value: 'C' } }))
    await act(async () => react_props(field()).onBlur!())
    await act(async () => react_props(field()).onChange!({ target: { value: 'A' } }))
    await show('B')
    await act(async () => {
      release()
      await held
    })
    await act(async () => react_props(field()).onBlur!())
    await act(async () => {})
    expect(value()).toBe('A')
    expect(posted).toEqual([['C', 'A'], ['A', 'C']])
  } finally {
    await act(async () => root.unmount())
    env.restore()
  }
})

test('typed words are not lost when the field closes and the first save is refused', async () => {
  const env = browser_install()
  const root = createRoot(env.doc.createElement('DIV') as unknown as Element)
  const posted: string[] = []
  let accepted = false
  const keep = async (text: string) => {
    posted.push(text)
    if (posted.length === 1) return 'The setting was not kept. Check storage and retry.'
    accepted = true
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
    await act(async () => {
      root.unmount()
    })
    await act(async () => {})
    expect(accepted).toBe(true)
    expect(posted).toEqual(['new words', 'new words'])
  } finally {
    env.restore()
  }
})
