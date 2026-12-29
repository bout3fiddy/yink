import type { Editor, TLPageId, TLShape, TLShapeId } from 'tldraw'

export function in_front(editor: Editor, shape: TLShape): boolean {
  return editor.getAncestorPageId(shape) === editor.getCurrentPageId()
}

export function shapes_page(editor: Editor, ids: readonly string[]): TLPageId | null {
  let page: TLPageId | null = null

  for (const id of ids) {
    const shape = editor.getShape(id as TLShapeId)

    if (shape === undefined) return null

    if (editor.isShapeHidden(shape)) continue

    const own = editor.getAncestorPageId(shape)

    if (own === undefined || (page !== null && own !== page)) return null

    page = own
  }

  return page
}

export function request_page(editor: Editor | null): TLPageId | undefined {
  if (editor === null || editor.getPages().length < 2) return undefined

  return editor.getCurrentPageId()
}
