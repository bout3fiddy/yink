import { expect, test } from 'bun:test'
import { Box, type Editor, type TLShape } from 'tldraw'
import { document_hash } from '../shared/document_hash'
import type { NativeViewChoice } from './native_view_choice'
import { render_heard, render_start } from './stage_render'

type RenderReply = {
  error?: string
  bounds?: { x: number; y: number; w: number; h: number }
  shapes?: { id: string }[]
  shapes_count?: number
}

type StubEntry = { id: string; box: Box; shown_chosen: boolean; shown_rest: boolean }

function stage_stub(entries: readonly StubEntry[]) {
  let mode: 'chosen' | 'rest' = 'chosen'
  const by_id = new Map(
    entries.map((entry) => [
      entry.id,
      { shape: { id: entry.id, type: 'geo', meta: {} } as unknown as TLShape, entry },
    ]),
  )
  const drawn: string[] = []
  const editor = {
    store: {
      scopedTypes: { document: new Set<string>() },
      allRecords: () => [],
      listen: () => () => {},
    },
    getCurrentPageId: () => 'page:1',
    getPage: () => ({ id: 'page:1' }),
    getShape: (id: string) => by_id.get(id)?.shape,
    getSortedChildIdsForParent: (parent: string) =>
      parent === 'page:1' ? entries.map((entry) => entry.id) : [],
    getAncestorPageId: () => 'page:1',
    getShapePageBounds: (shape: TLShape) => by_id.get(shape.id)?.entry.box,
    isShapeOfType: () => false,
    isShapeHidden: (shape: TLShape) => {
      const entry = by_id.get(shape.id)!.entry
      return mode === 'rest' ? !entry.shown_rest : !entry.shown_chosen
    },
    getShapeUtil: () => ({ getText: () => '' }),
    getBindingsFromShape: () => [],
    toImage: async (ids: readonly string[]) => {
      drawn.push(...ids.filter((id) => !editor.isShapeHidden(by_id.get(id)!.shape)))
      return { blob: new Blob(['png']) }
    },
  } as unknown as Editor
  const views = {
    at_rest: <T,>(run: () => T) => {
      expect(mode).toBe('chosen')
      mode = 'rest'
      try {
        return run()
      } finally {
        mode = 'chosen'
      }
    },
  } as unknown as NativeViewChoice
  return { editor, views, drawn }
}

async function run_render(ask: Record<string, unknown>, entries: readonly StubEntry[]) {
  const { editor, views, drawn } = stage_stub(entries)
  const session = '0123456789abcdef'
  const stop = render_start(editor, session, views)
  const original = globalThis.fetch
  let reply: RenderReply | undefined
  let sent!: () => void
  const delivered = new Promise<void>((done) => (sent = done))
  globalThis.fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      reply = JSON.parse(String(init?.body)) as RenderReply
      sent()
      return new Response('{}', { status: 200 })
    },
    { preconnect: original.preconnect },
  ) as typeof fetch
  try {
    render_heard(session, {
      type: 'render',
      id: '01234567-89ab-cdef-89ab-cdef01234567',
      document_hash: document_hash([]),
      ...ask,
    })
    await delivered
  } finally {
    globalThis.fetch = original
    stop()
  }
  return { reply, drawn }
}

test('area render lists and draws only shapes shown in the view at rest', async () => {
  const { reply, drawn } = await run_render(
    { area: { x: 0, y: 0, w: 40, h: 40 } },
    [
      { id: 'shape:rest', box: new Box(0, 0, 10, 10), shown_chosen: false, shown_rest: true },
      { id: 'shape:chosen', box: new Box(12, 0, 10, 10), shown_chosen: true, shown_rest: false },
      { id: 'shape:hidden', box: new Box(24, 0, 10, 10), shown_chosen: false, shown_rest: false },
    ],
  )
  expect(drawn).toEqual(['shape:rest'])
  expect(reply?.shapes?.map((shape) => shape.id)).toEqual(['shape:rest'])
  expect(reply?.shapes_count).toBe(1)
})

test('named render derives bounds from rest-visible shapes and refuses all-hidden', async () => {
  const entries = [
    { id: 'shape:rest', box: new Box(0, 0, 20, 20), shown_chosen: false, shown_rest: true },
    { id: 'shape:hidden', box: new Box(500, 500, 20, 20), shown_chosen: true, shown_rest: false },
  ]
  const mixed = await run_render({ shapes: ['shape:rest', 'shape:hidden'] }, entries)
  expect(mixed.drawn).toEqual(['shape:rest'])
  expect(mixed.reply?.shapes?.map((shape) => shape.id)).toEqual(['shape:rest'])
  expect(mixed.reply?.bounds?.w).toBeLessThan(200)

  const only_hidden = await run_render({ shapes: ['shape:hidden'] }, entries)
  expect(only_hidden.reply).toEqual({ error: 'nothing_there' })
  expect(only_hidden.drawn).toEqual([])
})
