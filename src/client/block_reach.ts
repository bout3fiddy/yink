import { Box, type Editor, type TLShape } from 'tldraw'
import { block_overhang, block_read } from '../shared/board_block'
import { shape_is_guest } from '../shared/multiplayer'

const size_px: Readonly<Record<string, number>> = { s: 18, m: 24, l: 36, xl: 44 }

export function block_card_box(editor: Editor, shape: TLShape): Box | undefined {
  if (!editor.isShapeOfType(shape, 'text')) return undefined

  const block = block_read(shape.meta)
  const bounds = editor.getShapePageBounds(shape)

  if (block === null || bounds === undefined) return undefined

  const { scale, size, richText } = shape.props
  const last = block.first + Math.max(1, richText.content.length) - 1
  const over = block_overhang(last, bounds.w / scale, size_px[size] ?? 18, scale)
  return new Box(
    bounds.x - over.left,
    bounds.y - over.top,
    bounds.w + over.left + over.right,
    bounds.h + over.top + over.bottom,
  )
}

export function blocks_reach(editor: Editor): Box | undefined {
  const page = editor.getCurrentPageBounds()
  let reach: Box | undefined

  for (const shape of editor.getCurrentPageShapes()) {
    if (shape_is_guest(shape)) continue
    const card = block_card_box(editor, shape)

    if (card !== undefined) reach = (reach ?? page?.clone() ?? card.clone()).union(card)
  }

  return reach
}
