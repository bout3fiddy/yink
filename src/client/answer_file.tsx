// A file in the answer that pins it: an agent that shares a file pins a comment to its shape,
// and the comment's row offers the file to download, above the press that shows it on the board.

import { useContext } from 'react'
import { useValue, type TLShape, type TLShapeId } from 'tldraw'
import { download_for, downloadable } from './download'
import { use_features } from './features_data'
import { FileGlyph, FileIconAction, FileLineSaid, file_title } from './file_card'
import { TalkBoard } from './talk_board'

export function AnswerFile({ ids }: { ids: readonly string[] }) {
  const board = useContext(TalkBoard)
  const flags = use_features()
  const editor = board?.editor ?? null
  const file = useValue(
    'answer file',
    () => {
      if (editor === null || board === null || ids.length !== 1) return null

      const shape = editor.getShape(ids[0] as TLShapeId) as TLShape | undefined
      return shape && downloadable(shape) ? download_for(editor, board.session, shape) : null
    },
    [editor, board?.session, ids.join(' ')],
  )

  if (flags?.files !== true || file === null) return null

  return (
    <div className="file-line answer-file">
      <FileGlyph type={file.type} small />
      <span className="file-line__words">
        <span className="file-line__name">{file_title(file)}</span>
        <FileLineSaid file={file} />
      </span>
      <FileIconAction file={file} />
    </div>
  )
}
