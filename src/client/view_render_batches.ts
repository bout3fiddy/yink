import { computed, Editor, type TLShapeId, type TLStore } from 'tldraw'
import type { NativeViewChoice } from './native_view_choice'
import { shape_batches } from './shape_batches'
import { sheet_paint_order } from './sheet_paint_order'

function viewport_batch(editor: Editor, ids: readonly TLShapeId[]) {
  return computed(
    'viewport batch',
    () => {
      const viewport = editor.getViewportPageBounds()
      const outside: TLShapeId[] = []

      for (const id of ids) {
        const shape = editor.getShape(id)

        if (!shape || !editor.getShapeUtil(shape).canCull(shape)) continue

        const bounds = editor.getShapePageBounds(id)

        if (!bounds || !viewport.includes(bounds)) outside.push(id)
      }

      return outside
    },
    {
      isEqual: (a: TLShapeId[], b: TLShapeId[]) =>
        a.length === b.length && a.every((id, i) => id === b[i]),
    },
  )
}

type Lists = { painting: { get(): ReturnType<Editor['getRenderingShapes']> }; outside: Outside }
type Outside = { get(): Set<TLShapeId> }

function lists_build(editor: Editor): Lists {
  const blocks = shape_batches(
    () => [...editor.getCurrentPageShapeIds()],
    (ids) => {
      return viewport_batch(editor, ids)
    },
  )
  const outside = computed('sheet viewport', () => {
    const result = new Set<TLShapeId>()

    for (const { value } of blocks.get()) {
      for (const id of value.get()) result.add(id)
    }

    return result
  })
  return { painting: sheet_paint_order(editor), outside }
}

const views_named = new WeakMap<TLStore, NativeViewChoice>()
const lists_kept = new WeakMap<Editor, Lists>()
const stock = {
  render: Editor.prototype.getRenderingShapes,
  not_visible: Editor.prototype.getNotVisibleShapes,
}

function lists_of(editor: Editor): Lists | null {
  if (!views_named.get(editor.store)?.effect(editor)) return null

  let lists = lists_kept.get(editor)

  if (lists === undefined) lists_kept.set(editor, (lists = lists_build(editor)))

  return lists
}

Editor.prototype.getRenderingShapes = function (this: Editor) {
  return lists_of(this)?.painting.get() ?? stock.render.call(this)
}
Editor.prototype.getNotVisibleShapes = function (this: Editor) {
  return lists_of(this)?.outside.get() ?? stock.not_visible.call(this)
}

export function view_render_expect(store: TLStore, views: NativeViewChoice): void {
  if (views_named.get(store) !== views) views_named.set(store, views)
}

export function view_render_install(editor: Editor, views: NativeViewChoice) {
  view_render_expect(editor.store, views)
  return () => {
    views_named.delete(editor.store)
    lists_kept.delete(editor)
  }
}
