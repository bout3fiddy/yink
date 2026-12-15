// A file in the answer that pins it, a PDF or a video: an agent that shares one pins a comment
// to its shape, and the comment's row offers the file to download, above the press that shows
// it on the board. A picture pinned is only a place.

import { useContext } from 'react'
import { useValue, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { download_for } from './download'
import { shared_file } from './board_files'
import { use_features } from './features_data'
import { FileGlyph, FileIconAction, FileLineSaid, file_title } from './file_card'
import { TalkBoard } from './talk_board'

// Only where the chat lies beside a canvas: elsewhere, as on Home, there is no file to take.
export function AnswerFile({ ids }: { ids: readonly string[] }) {
  const board = useContext(TalkBoard)

  if (board?.editor == null || ids.length !== 1) return null

  return <AnswerFileShown editor={board.editor} session={board.session} id={ids[0]!} />
}

type Shown = { editor: Editor; session: string; id: string }

function AnswerFileShown({ editor, session, id }: Shown) {
  const flags = use_features()
  const file = useValue(
    'answer file',
    () => {
      const shape = editor.getShape(id as TLShapeId) as TLShape | undefined
      return shape && shared_file(shape) ? download_for(editor, session, shape) : null
    },
    [editor, session, id],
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
