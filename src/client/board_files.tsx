// The files shared on the board: its PDFs and videos, never the pictures pasted or drawn in.
// They live with the board's pages: the count at the head of the pages box is a switch, its
// pages or its files (`board_pages_view.tsx`). The files lie grouped by page, each a likeness,
// a name, a size and Download; pressing a name goes to the file on the board.

import './board_files.css'
import { useValue, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { pdf_hash } from '../shared/artifact'
import { download_for, type Download } from './download'
import { FileGlyph, FileIconAction, FileLineSaid, file_title } from './file_card'
import { Button } from './button'

type BoardFile = { readonly id: TLShapeId; readonly file: Download }
export type PageFiles = { readonly page: string; readonly files: readonly BoardFile[] }

// A file shared on the board: a PDF or a video. A picture is drawing, not a file.
export const shared_file = (shape: TLShape | undefined) =>
  shape !== undefined && (shape.type === 'video' || pdf_hash(shape) !== null)

function files_of(editor: Editor, session: string): PageFiles[] {
  const pages: PageFiles[] = []

  for (const page of editor.getPages()) {
    const files: BoardFile[] = []

    for (const id of editor.getPageShapeIds(page.id)) {
      const shape = editor.getShape(id)

      if (!shared_file(shape) || editor.isShapeHidden(shape!)) continue

      const file = download_for(editor, session, shape!)

      if (file !== null) files.push({ id, file })
    }

    if (files.length > 0) pages.push({ page: page.id, files })
  }

  assert(
    pages.every(({ files }) => files.length > 0),
    'a page listed holds a file',
  )
  return pages
}

// The board's files by page, or none where there is no board to fetch them from.
export function use_file_pages(editor: Editor, session: string | null): PageFiles[] {
  return useValue('board files', () => (session === null ? [] : files_of(editor, session)), [
    editor,
    session,
  ])
}

export const files_count = (pages: readonly PageFiles[]) =>
  pages.reduce((sum, { files }) => sum + files.length, 0)

type ListProps = {
  pages: readonly PageFiles[]
  named: (page: string) => string
  go: (id: TLShapeId) => void
}

export function FilesByPage({ pages, named, go }: ListProps) {
  if (pages.length === 0) {
    return <p className="board-files__none">A PDF or video shared here shows here.</p>
  }

  return (
    <div className="board-files">
      {pages.map(({ page, files }) => (
        <section key={page} aria-label={named(page)}>
          <h4>{named(page)}</h4>
          <ul>
            {files.map(({ id, file }) => (
              <li key={id} className="file-line">
                <Button
                  kind="row"
                  className="board-files__go"
                  aria-label={'Show on the board: ' + file_title(file)}
                  onClick={() => go(id)}
                >
                  <FileGlyph type={file.type} small />
                  <span className="file-line__words">
                    <span className="file-line__name">{file_title(file)}</span>
                    <FileLineSaid file={file} />
                  </span>
                </Button>
                <FileIconAction file={file} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
