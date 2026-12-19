import { expect, mock, test } from 'bun:test'
import { Box, TLDOCUMENT_ID, type Editor } from 'tldraw'

mock.module('@tldraw/assets/imports.vite', () => ({ getAssetUrlsByImport: () => ({}) }))
const { export_lane } = await import('./export_lane')
const { NativeViewChoice } = await import('./native_view_choice')
const { canvas_image } = await import('./stage_mount')

test('a queued whole-board export renders at rest without holding rest across awaits', async () => {
  const views = new NativeViewChoice()
  const document_record = {
    id: TLDOCUMENT_ID,
    typeName: 'document',
    meta: { view_controls: [{ id: 'view', kind: 'toggle', label: 'View of the drawing' }] },
  }
  const bounds_seen: string[] = []
  const draw_seen: string[] = []
  let finish_image!: () => void
  const editor = {
    store: { get: () => document_record },
    getCurrentPageShapeIds: () => new Set(['shape:a']),
    getCurrentPageShapes: () => [],
    getCurrentPageBounds: () => {
      bounds_seen.push(views.effect(editor as unknown as Editor)!.state.view!)
      return new Box(0, 0, 10, 10)
    },
    toImage: (ids: readonly string[]) => {
      draw_seen.push(views.effect(editor as unknown as Editor)!.state.view!)
      expect(ids).toEqual(['shape:a'])
      return new Promise((done) => {
        finish_image = () => done({ blob: new Blob(['png']) })
      })
    },
  } as unknown as Editor

  expect(views.choose(editor, 'view', 'on')).toBe(true)

  // Occupy the shared export lane (as page_thumbs does), then queue canvas_image behind it.
  let release_thumb!: () => void
  const held = new Promise<null>((done) => {
    release_thumb = () => done(null)
  })
  const thumb = export_lane(() => held, editor)
  const pending = canvas_image(editor, undefined, views)

  // While queued, the chosen view stays in effect and other at_rest renders can still run.
  expect(views.effect(editor)?.state.view).toBe('on')
  expect(views.at_rest(() => views.effect(editor)?.state.view)).toBe('off')
  expect(views.effect(editor)?.state.view).toBe('on')

  release_thumb()
  await thumb
  await Promise.resolve()

  // Bounds and toImage both started in the rest view, and the live view returned to chosen
  // before the async PNG encoding even resolved.
  expect(bounds_seen.length).toBeGreaterThan(0)
  expect(bounds_seen.every((view) => view === 'off')).toBe(true)
  expect(draw_seen).toEqual(['off'])
  expect(views.effect(editor)?.state.view).toBe('on')
  expect(views.at_rest(() => views.effect(editor)?.state.view)).toBe('off')

  finish_image()
  const bytes = await pending
  expect(bytes instanceof Uint8Array).toBe(true)
  expect(views.effect(editor)?.state.view).toBe('on')
})
